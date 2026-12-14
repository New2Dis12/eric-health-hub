import { z } from 'zod'
import type { Context } from './context'
import { positive } from './capacity'

export function timedLap(start: number, end: number, active: number | null | undefined): active is number {
  return end > start && positive(active) && Math.abs(active - (end - start)) <= 1
}
export function matchedLap(
  steady: boolean,
  main: boolean,
  paused: boolean,
  active: number,
  pulse: number | null | undefined,
  output: number | null | undefined,
): output is number {
  return (
    steady &&
    main &&
    !paused &&
    active >= 300 &&
    positive(pulse) &&
    Math.abs(pulse - 140) <= 5 &&
    output != null &&
    Number.isFinite(output) &&
    output >= 0
  )
}

// Only private reviewed imports. The operator verifies these fields against
// the original FIT. Never accept a calculated pace or create a session.
const timestamp = z.iso.datetime({ offset: true })
export const nativeRun = z.strictObject({
  id: z.int().positive().safe(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  sport: z.literal('running'),
  origin: z.literal('garmin_device'),
  start: timestamp,
  elapsed: z.number().positive(),
  timer: z.number().positive(),
  laps: z
    .array(
      z.strictObject({
        index: z.int().nonnegative(),
        start: timestamp,
        end: timestamp,
        intensity: z.string().nullable(),
        seconds: z.number().positive(),
        bpm: z.number().positive().max(254).nullable(),
        mps: z.number().nonnegative().nullable(),
      }),
    )
    .min(1)
    .max(100),
})
export function reviewedRun(r: z.infer<typeof nativeRun>, ctx: Context, at: string, seconds: number | null) {
  const selected = ctx.mainLaps
  if (
    ctx.sport !== 'run' ||
    ctx.phase !== 'steady' ||
    !selected ||
    selected.sha256 !== r.sha256 ||
    Date.parse(at) !== Date.parse(r.start) ||
    seconds !== r.elapsed ||
    r.elapsed !== r.timer ||
    new Set(selected.indices).size !== selected.indices.length
  )
    throw Error('Stale or paused run')
  const seen = new Set<number>()
  let last = Date.parse(at) / 1000,
    time = 0,
    distance = 0
  const used: number[] = []
  for (const lap of r.laps) {
    const start = Date.parse(lap.start) / 1000,
      end = Date.parse(lap.end) / 1000
    if (seen.has(lap.index) || start < last || end <= start || end > Date.parse(at) / 1000 + r.elapsed + 1)
      throw Error('Invalid lap sequence')
    seen.add(lap.index)
    last = end
    const main =
      selected.indices.includes(lap.index) && (lap.intensity === null || lap.intensity === 'active')
    if (
      timedLap(start, end, lap.seconds) &&
      matchedLap(true, main, false, lap.seconds, lap.bpm, lap.mps) &&
      lap.mps > 0
    ) {
      used.push(lap.index)
      time += lap.seconds
      distance += lap.seconds * lap.mps
    }
  }
  if (!time || selected.indices.some((i) => !seen.has(i))) throw Error('Insufficient native lap evidence')
  return { source: 'garmin:' + r.id, sha256: r.sha256, used, speed: distance / time }
}
