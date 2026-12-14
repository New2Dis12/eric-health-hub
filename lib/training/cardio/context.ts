import { z } from 'zod'
import type { SessionSnapshot } from '../session'
import { positive, type Sport, type Trial } from './capacity'

// Factual evidence, never populated from a prescribed target or an RPE score.
export const cardioContext = z.strictObject({
  sport: z.enum(['run', 'bike', 'row']),
  environment: z.enum(['indoor', 'outdoor']).optional(),
  phase: z.enum(['whole', 'steady', 'work', 'warmup', 'recovery', 'mixed', 'partial']).optional(),
  effort: z.enum(['maximal', 'near-maximal', 'submaximal']).optional(),
  continuous: z.boolean().optional(),
  protocol: z.enum(['race', 'time trial', '20 min FTP test']).optional(),
  setup: z.string().trim().min(1).max(48).optional(),
  grade: z.number().min(-50).max(50).optional(),
  mainLaps: z
    .strictObject({
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      indices: z.array(z.int().nonnegative()).min(1).max(100),
    })
    .optional(),
  format: z.string().trim().min(1).max(48).optional(),
})
export type Context = z.infer<typeof cardioContext>
export function intent(snapshot?: SessionSnapshot | null) {
  const text = [snapshot?.title, snapshot?.purpose].join(' ')
  if (/\b(?:intervals?|mixed|practice|rehearsal|simulation)\b/i.test(text)) return
  if (/\bftp\b/i.test(text) && /\btest\b/i.test(text) && /\b20[- ]?min/i.test(text)) return '20 min FTP test'
  if (/\btime[- ]trial\b/i.test(text)) return 'time trial'
  if (/\brace\b/i.test(text)) return 'race'
}
export function setting(sport: Sport, text: string, ctx?: Context, machine = false) {
  const words = [text, ctx?.setup]
    .join(' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[_-]/g, ' ')
  const peloton = machine || /\bpeloton\b/.test(words)
  const outside = ctx?.environment === 'outdoor' || /\b(outdoor|outside|road|trail)\b/.test(words)
  const inside =
    peloton || ctx?.environment === 'indoor' || /\b(indoor|treadmill|tread|ergometer|erg|concept ?2)\b/.test(words)
  if (inside === outside) return 'Unverified setting'
  const terrain = /\btrack\b/.test(words)
    ? ' track'
    : /\btrail\b/.test(words)
      ? ' trail'
      : /\broad\b/.test(words)
        ? ' road'
        : ''
  const equipment = peloton
    ? 'Peloton'
    : /\bconcept ?2\b/.test(words)
      ? 'Concept2'
      : outside
        ? 'Outdoor' + terrain
        : sport === 'run'
          ? 'Treadmill'
          : 'Indoor'
  const grade = ctx?.grade ?? /(-?\d+(?:\.\d+)?)\s*%/.exec(text)?.[1]
  const detail = ctx?.setup
    ?.trim()
    .toLowerCase()
    .replace(/[_ -]+/g, ' ')
  return [
    equipment,
    detail &&
    !/^(peloton( bike| tread| row)?[+]?|treadmill|indoor|outdoor|concept ?2|outdoor (track|road|trail))$/.test(
      detail,
    )
      ? detail
      : undefined,
    grade != null ? Number(grade) + '% grade' : null,
  ]
    .filter(Boolean)
    .join(' · ')
}
export function environment(setup: string) {
  return setup === 'Unverified setting' ? undefined : setup.startsWith('Outdoor') ? 'outdoor' : 'indoor'
}
export function qualify(
  e: { sport: Sport; setup: string; date: string; at: number; id: string },
  actual: { meters?: number | null; seconds?: number | null; watts?: number | null },
  ctx: Context,
  planned?: Trial['protocol'],
): Trial | undefined {
  const protocol = ctx.protocol ?? planned,
    env = environment(e.setup)
  if (
    !env ||
    ctx.sport !== e.sport ||
    ctx.continuous !== true ||
    ctx.phase !== 'whole' ||
    !positive(actual.seconds) ||
    !ctx.effort ||
    ctx.effort === 'submaximal' ||
    !protocol
  )
    return
  if (
    (e.sport === 'run' && protocol !== '20 min FTP test' && positive(actual.meters)) ||
    (e.sport === 'bike' &&
      protocol === '20 min FTP test' &&
      ctx.effort === 'maximal' &&
      actual.seconds === 1200 &&
      positive(actual.watts))
  ) {
    return {
      sport: e.sport,
      id: e.id,
      date: e.date,
      start: e.at,
      setup: e.setup,
      environment: env,
      protocol,
      effort: ctx.effort,
      continuous: true,
      verified: true,
      seconds: actual.seconds,
      meters: actual.meters ?? undefined,
      meanWatts: actual.watts ?? undefined,
    }
  }
}
