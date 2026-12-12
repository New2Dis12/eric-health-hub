import type { TrainingHistoryItem } from './history'
import { benchmarkPerformance } from './context-models'
import { intervalActual, strengthActual } from './logging-models'
import { estimateWorkingSet, selectCurve } from './strength-estimate'

export type Point = { date: string; value: number; id: string }
export function imperial(value: number, unit: string) {
  if (unit === 'kg') return value / 0.45359237
  if (unit === 'cm') return value / 2.54
  return value
}

export function movementName(key: string) {
  return key
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

const metrics = {
  estimate: ['Estimated 1RM', 'lb'],
  duration: ['Recorded duration', 'sec'],
  distance: ['Recorded distance', 'm'],
  load: ['External load', 'lb'],
  reps: ['Completed repetitions', 'reps'],
} as const
type Metric = keyof typeof metrics
type Observation = {
  source: TrainingHistoryItem
  basis: string
  values: Partial<Record<Metric, number>>
  note: string
  description: string
}

function observe(key: string, source: TrainingHistoryItem): Observation {
  const d = source.details
  const row: Observation = { source, basis: '', values: {}, note: '', description: '' }
  if (source.category === 'benchmark') {
    row.basis = 'Historical benchmark'
    const parsed = benchmarkPerformance.safeParse(d.performance)
    row.note = 'Historical evidence only · load basis or actual set effort unconfirmed'
    if (!parsed.success) return row
    const b = parsed.data
    row.description = [
      b.sets && b.sets + ' sets',
      b.reps && b.reps + ' reps',
      b.target && b.target.value + ' ' + b.target.unit,
      b.durationSeconds && b.durationSeconds + ' sec',
      b.rpe && 'Benchmark RPE ' + b.rpe.min + '–' + b.rpe.max,
      ...(b.targets?.map((m) => m.range && m.metric + ' ' + m.range.min + '–' + m.range.max + ' ' + m.unit) ??
        []),
    ]
      .filter(Boolean)
      .join(' · ')
    if (d.verificationStatus === 'verified') {
      if (b.reps != null) row.values.reps = b.reps
      if (b.durationSeconds != null) row.values.duration = b.durationSeconds
      for (const m of b.targets ?? []) {
        if (m.metric === 'distance' && m.range && m.range.min === m.range.max)
          row.values.distance = meters(m.range.min, m.unit)
      }
    }
    return row
  }
  if (source.category === 'interval') {
    const result = intervalActual.safeParse(d.actual)
    row.basis = 'Intervals'
    if (!result.success) return row
    row.description = result.data.metrics
      .filter((m) => m.value != null)
      .map((m) => m.metric + ' ' + m.value + ' ' + m.unit)
      .join(' · ')
    if (result.data.rpe != null) row.description += ' · Interval RPE ' + result.data.rpe
    for (const m of result.data.metrics) {
      if (m.value == null) continue
      if (m.metric === 'duration') row.values.duration = m.value
      if (m.metric === 'distance') row.values.distance = meters(m.value, m.unit)
    }
    return row
  }

  const set = strengthActual.safeParse(d.actual)
  if (!set.success) return { ...row, note: 'Incomplete set record' }
  const { reps, load, rir, rpe, rpeScale } = set.data
  row.basis = load
    ? { total: 'Total load', per_hand: 'Per hand', added: 'Added load', bodyweight: 'Bodyweight' }[load.basis]
    : 'No recorded load'
  row.description = [
    'Set ' + d.setOrdinal,
    load && load.value + ' ' + load.unit,
    reps != null && reps + ' reps',
    rpe != null && 'Set RPE ' + rpe,
    rir != null && 'RIR ' + rir,
  ]
    .filter(Boolean)
    .join(' · ')
  if (reps != null) row.values.reps = reps
  if (load && load.basis !== 'bodyweight') row.values.load = imperial(load.value, load.unit)
  const curve = selectCurve(key, d.equipment)
  const effort =
    rir != null
      ? { scale: 'rir' as const, value: rir }
      : rpe != null && rpeScale
        ? { scale: rpeScale, value: rpe }
        : null
  const estimate = estimateWorkingSet(curve, reps, load, effort)
  if (/\b(recovery|deload)\b/i.test(String(d.purpose ?? ''))) row.note = 'Recovery exposure'
  else if (rir != null && rpeScale && rpe != null && rir !== 10 - rpe)
    row.note = 'Conflicting reserve records'
  else if (!curve) row.note = 'Recorded progression only for this movement'
  else if (!effort) row.note = 'Set reserve or lifting RPE scale unavailable'
  else if (!estimate) row.note = 'Outside eligible load, effort or repetition range'
  else {
    row.values.estimate = imperial(estimate.value, estimate.load.unit)
    row.note =
      estimate.version +
      ' · ' +
      estimate.adjustment.effectiveReps +
      ' effective reps · ' +
      row.values.estimate.toFixed(1) +
      ' lb'
  }
  return row
}

function meters(value: number, unit: string) {
  return unit === 'mi' ? value * 1609.344 : unit === 'km' ? value * 1000 : value
}

// One exact exercise key per read. Labels and comparison notes are evidence,
// never series identifiers. Revisions are resolved by the history reader.
export function strengthTrends(key: string, records: TrainingHistoryItem[]) {
  const variants = new Map<string, Observation[]>()
  for (const source of records) {
    const row = observe(key, source)
    const equipment = String(source.details.equipment ?? '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase()
    const identity = JSON.stringify([equipment, row.basis])
    const rows = variants.get(identity) ?? []
    rows.push(row)
    variants.set(identity, rows)
  }
  return Array.from(variants, ([identity, rows]) => {
    const label =
      [rows[0].source.details.equipment, rows[0].basis].filter(Boolean).join(' · ') || 'Unspecified'
    const metric = (Object.keys(metrics) as Metric[]).find((m) => rows.some((r) => r.values[m] != null))
    const points = new Map<string, Point>()
    if (metric)
      for (const row of rows) {
        const value = row.values[metric]
        if (value == null) continue
        const { id, date, details } = row.source
        const exposure =
          details.sessionId && details.occurrenceId ? JSON.stringify([details.sessionId, details.occurrenceId]) : id
        const current = points.get(exposure)
        if (!current || value > current.value) points.set(exposure, { id, date, value })
      }
    return {
      identity,
      label,
      rows,
      metric,
      axis: metric && metrics[metric],
      points: [...points.values()].reverse(),
    }
  }).sort(
    (a, b) =>
      Number(b.metric === 'estimate') - Number(a.metric === 'estimate') || b.points.length - a.points.length,
  )
}
