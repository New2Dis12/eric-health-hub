import { z } from 'zod'
import { actualValues } from './capacity'
import { best, type Span } from './windows'

// Private reconciliation only. Input is a verified recording, never a
// user-supplied chart point. Retain its digest and derived windows, not samples.
export const nativePower = z.strictObject({
  id: z.number().int().positive().safe(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  elapsed: z.number().positive(),
  timer: z.number().positive(),
  samples: z
    .array(z.tuple([z.number().int(), z.number().min(0).nullable()]))
    .min(2)
    .max(20000),
})
export function reviewedPower(
  r: z.infer<typeof nativePower>,
  at: string,
  metrics: Parameters<typeof actualValues>[0],
) {
  const start = Date.parse(at) / 1000
  if (r.elapsed !== r.timer || actualValues(metrics).seconds !== r.elapsed)
    throw Error('Conflicting or paused ride')
  const spans: Span[] = []
  for (let i = 1; i < r.samples.length; i++) {
    const [a, value] = r.samples[i - 1],
      b = r.samples[i][0]
    if (b <= a || a < start || b > start + r.elapsed) throw Error('Unverified sample time')
    if (value !== null && b - a <= 5) spans.push({ start: a, end: b, value })
  }
  const windows = [60, 300, 1200].flatMap((seconds) => {
    const w = best(spans, seconds)
    return w ? [{ seconds, start: w.start, mean: w.mean }] : []
  })
  return { source: 'garmin:' + r.id, sha256: r.sha256, windows }
}
