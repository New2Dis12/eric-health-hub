import { positive, type Sport } from './capacity'
import { comparisonWindow } from '../paired-evidence'
import type { SourceEvidence } from '../source-evidence-models'

// UTC seconds. A point represents only the following bounded sampling interval.
// Never extend past the last sample, cross missing readings or fill a pause.
export type Span = { start: number; end: number; value: number }
export type Window = { start: number; end: number }
export function series(
  source: SourceEvidence,
  field: 'heartRateBpm' | 'powerWatts' | 'speedMetersPerSecond' | 'distanceMeters' | 'cadenceCyclesPerMinute',
) {
  const bounds = comparisonWindow(source)
  const { columns, samples, units } = source.sensors
  const x = columns.indexOf('timestampUtc'),
    y = columns.indexOf(field)
  const result: Span[] = []
  if (
    !bounds ||
    x < 0 ||
    y < 0 ||
    units[y] !==
      {
        cadenceCyclesPerMinute: 'cycles/min',
        heartRateBpm: 'bpm',
        powerWatts: 'W',
        speedMetersPerSecond: 'm/s',
        distanceMeters: 'm',
      }[field]
  )
    return result
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1],
      b = samples[i]
    const start = Date.parse(String(a[x])) / 1000,
      end = Date.parse(String(b[x])) / 1000
    if (!(end > start)) return []
    const v = a[y],
      next = b[y]
    if (
      start < bounds.start / 1000 ||
      end > bounds.end / 1000 ||
      end - start > 5 ||
      typeof v !== 'number' ||
      !Number.isFinite(v) ||
      v < 0
    )
      continue
    if (field === 'heartRateBpm' && !positive(v)) continue
    if (field === 'distanceMeters') {
      if (typeof next !== 'number' || !Number.isFinite(next) || next < v) continue
      result.push({ start, end, value: (next - v) / (end - start) })
    } else result.push({ start, end, value: v })
  }
  return result
}
// For piecewise constant signals every maximum touches a breakpoint on
// at least one side. Evaluate both directions with a sliding integral.
export function best(spans: Span[], seconds: number) {
  if (!positive(seconds)) return null
  let winner: (Window & { mean: number }) | undefined
  for (const reverse of [false, true]) {
    const rows = reverse ? spans.map((x) => ({ start: -x.end, end: -x.start, value: x.value })).reverse() : spans
    let i = 0,
      total = 0
    for (let j = 0; j < rows.length; j++) {
      const { start, end, value } = rows[j]
      if (j && rows[j - 1].end !== start) {
        total = 0
        i = j
      }
      total += value * (end - start)
      const left = end - seconds
      while (i < j && rows[i].end <= left) {
        total -= rows[i].value * (rows[i].end - rows[i].start)
        i++
      }
      if (rows[i].start > left) continue
      const mean = (total - (left - rows[i].start) * rows[i].value) / seconds
      const at = reverse ? -end : left
      if (!winner || mean > winner.mean || (mean === winner.mean && at < winner.start))
        winner = { start: at, end: at + seconds, mean }
    }
  }
  return winner ?? null
}

function synchronized(output: Span[], heart: Span[], w: Window) {
  let i = 0,
    j = 0,
    time = 0,
    external = 0,
    pulse = 0,
    last = w.start,
    count = 0
  while (i < output.length && j < heart.length) {
    const a = output[i],
      b = heart[j]
    const start = Math.max(a.start, b.start, w.start),
      end = Math.min(a.end, b.end, w.end)
    if (end > start) {
      if (start - last > 5) return null
      time += end - start
      external += (end - start) * a.value
      pulse += (end - start) * b.value
      count++
      last = end
    }
    if (a.end <= b.end) i++
    if (b.end <= a.end) j++
  }
  const coverage = time / (w.end - w.start)
  if (w.end - last > 5 || coverage < 0.9 || !positive(pulse) || !positive(external)) return null
  return {
    coverage,
    count,
    seconds: time,
    hr: pulse / time,
    output: external / time,
    efficiency: external / pulse,
  }
}
export type Segment = Window & {
  kind: 'steady' | 'warmup' | 'cooldown' | 'hard' | 'recovery'
  verified: boolean
  stable: boolean
  setup: string
}
export function aerobic(output: Span[], heart: Span[], w: Segment) {
  if (!w.verified || !w.stable || !w.setup || w.kind !== 'steady' || !(w.end - w.start >= 300)) return null
  const full = synchronized(output, heart, w)
  if (!full) return null
  const middle = (w.start + w.end) / 2
  const a = synchronized(output, heart, { start: w.start, end: middle }),
    b = synchronized(output, heart, { start: middle, end: w.end })
  const durability =
    w.end - w.start >= 1200 && a && b && Math.abs(a.output - b.output) <= 0.1 * a.output
      ? {
          first: a,
          second: b,
          drift: (100 * (b.hr - a.hr)) / a.hr,
          decoupling: (100 * (a.efficiency - b.efficiency)) / a.efficiency,
        }
      : null
  return { ...full, window: w, durability }
}
type Stable = NonNullable<ReturnType<typeof aerobic>> & { id: string; sport: Sport }
export function reference(rows: Stable[], setup: string, sport: Sport, axis: 'hr' | 'output') {
  if (axis === 'output' && sport !== 'run') return null
  const target = axis === 'hr' ? 140 : 5.5 * 0.44704,
    tolerance = axis === 'hr' ? 5 : 0.2 * 0.44704
  const field = axis === 'hr' ? 'output' : 'hr'
  const data = rows.filter((r) => r.window.setup === setup && r.sport === sport).sort((a, b) => a[axis] - b[axis])
  const observed = data.filter((r) => Math.abs(r[axis] - target) <= tolerance)
  const exposures = new Set(data.map((r) => r.id)).size
  const right = data.findIndex((r) => r[axis] >= target),
    a = data[right - 1],
    b = data[right]
  const interpolation =
    exposures >= 3 && a && b && b[axis] > target
      ? {
          value: a[field] + ((target - a[axis]) * (b[field] - a[field])) / (b[axis] - a[axis]),
          sources: [a.id, b.id],
        }
      : null
  return { observed, exposures, interpolation, target, tolerance, windows: data.length }
}
export type Rep = Window & {
  id: string
  kind: 'hard' | 'recovery'
  verified: boolean
  setup: string
  format: string
  mode: string
  meters?: number
  output: number | null
  cadence?: number
}
export function repeatability(reps: Rep[], heart: Span[]) {
  const valid = reps.filter((r) => r.verified && r.end > r.start).sort((a, b) => a.start - b.start)
  if (valid.some((r, i) => i > 0 && valid[i - 1].end > r.start)) return []
  const groups = new Map<string, (Rep & { recoveryMode?: string; hrRecovery: number | null })[]>()
  const at = (t: number) => heart.find((s) => s.start === t)?.value
  valid.forEach((r, i) => {
    if (
      r.kind !== 'hard' ||
      !r.setup ||
      !r.format ||
      r.output === null ||
      !Number.isFinite(r.output) ||
      r.output < 0
    )
      return
    const next = valid[i + 1]
    const recovery =
      next?.kind === 'recovery' &&
      next.setup === r.setup &&
      next.format === r.format &&
      !!next.mode &&
      next.start === r.end &&
      next.end >= r.end + 60
        ? next
        : null
    const before = at(r.end),
      after = at(r.end + 60)
    const key = JSON.stringify([r.setup, r.format, positive(r.meters) ? ['m', r.meters] : ['s', r.end - r.start]])
    const group = groups.get(key) ?? []
    group.push({
      ...r,
      recoveryMode: recovery?.mode,
      hrRecovery: recovery && positive(before) && positive(after) ? before - after : null,
    })
    groups.set(key, group)
  })
  return [...groups.values()].map((rows) => {
    const values = rows.map((r) => r.output!),
      n = rows.length
    const mean = values.reduce((s, v) => s + v, 0) / n
    const seconds = rows.reduce((s, r) => s + r.end - r.start, 0)
    return {
      rows,
      n,
      weightedMean: rows.reduce((s, r) => s + r.output! * (r.end - r.start), 0) / seconds,
      cv:
        n >= 3 && mean > 0 ? (100 * Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / n)) / mean : null,
      decline: n >= 2 && values[0] > 0 ? (100 * (values[0] - values[n - 1])) / values[0] : null,
    }
  })
}

export function demonstrated(e: SourceEvidence) {
  if (e.coverage.samplesTruncated || e.coverage.sampleIntervalSeconds !== 1) {
    const saved = e.powerWindows
    if (e.modality !== 'bike' || !saved || saved.sha256 !== e.contentSha256) return []
    return saved.windows.map((w) => ({
      ...w,
      end: w.start + w.seconds,
      source: e.sourceId,
      unit: 'W',
      basis: 'power',
      meters: undefined,
      paceSecondsPerKm: undefined,
    }))
  }
  const elapsed = e.summary.find((x) => x.field === 'elapsedSeconds')?.value
  const timer = e.summary.find((x) => x.field === 'timerSeconds')?.value
  // Without timer event boundaries we cannot safely locate a recorded pause.
  if (elapsed != null && timer != null && Math.abs(elapsed - timer) > 0.001) return []
  const bike = e.modality === 'bike'
  if (!bike && e.modality !== 'run') return []
  const speed = series(e, bike ? 'powerWatts' : 'speedMetersPerSecond')
  const distance = bike ? [] : series(e, 'distanceMeters')
  return (bike ? [5, 60, 300, 1200] : [60, 300, 600, 1200]).flatMap((seconds) => {
    const measured = best(speed, seconds)
    const winner = measured ?? best(distance, seconds)
    if (!winner || (!bike && winner.mean <= 0)) return []
    return [
      {
        source: e.sourceId,
        seconds,
        ...winner,
        unit: bike ? 'W' : 'm/s',
        basis: bike ? 'power' : measured ? 'speed' : 'distance delta',
        ...(!bike && { meters: winner.mean * seconds, paceSecondsPerKm: 1000 / winner.mean }),
      },
    ]
  })
}
