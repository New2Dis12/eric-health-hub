import { canonicalKey } from './identity'
import { observation } from './observation'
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
      ...(b.targets?.map((m) => m.range && m.metric + ' ' + m.range.min + '–' + m.range.max + ' ' + m.unit) ?? []),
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
  if (rir != null && rpeScale && rpe != null && rir !== 10 - rpe) row.note = 'Conflicting reserve records'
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

// Older prescriptions lack a typed context. Look for a session label, not
// coaching prose such as "progress if recovery permits" or "after the race".
function excludedContext(details: TrainingHistoryItem['details']) {
  const context = details.performanceContext
  if (context) return context === 'training' ? null : context
  const purpose = String(details.purpose ?? '').trim()
  const label = /^(?:(?:active|easy|planned|intentional|light|strength|mock|partner|post[- ]event|upper body|lower body|full body)\s+)?(recovery|deload|event|race|competition)\b/i
  // A legacy title can be followed by punctuation or a free-form qualifier.
  // Keep conditions such as "Recovery permitting" distinct from session titles.
  const condition = /^[\s-]*(?:permit(?:s|ting)?|allows?|dependent|contingent|is|looks|check|status|readiness)\b/i
  for (const part of purpose.split(/\s+[–—-]\s+|[:;|([\]]/)) {
    const heading = part.trim()
    const match = label.exec(heading)
    if (!match || condition.test(heading.slice(match[0].length))) continue
    return match[1].toLowerCase()
  }
  return null
}

function actualRow(key: string, source: TrainingHistoryItem) {
  const fact = source.category === 'benchmark' ? observation.safeParse(source.details.performance) : null
  let row: Observation
  if (fact?.success) {
    const f = fact.data
    const details = {
      ...source.details,
      equipment: f.equipment,
      variant: f.variant,
      performanceContext: f.context,
      sessionStatus: f.status,
      setOrdinal: f.ordinal,
      revision: f.revision,
      exposure: f.exposure,
      actual: { ...(f.set ?? f.interval), source: 'user_reported' },
    }
    const item = { ...source, details }
    row = observe(key, { ...item, category: f.interval ? 'interval' : 'strength_set' })
    row.source = item
    if (
      f.precision !== 'exact' ||
      source.details.verificationStatus !== 'verified' ||
      canonicalKey(f.originalKey) !== key
    ) {
      row.values = {}
      row.note = 'Unconfirmed or non-exact evidence'
      if (f.precision !== 'exact') row.description = ''
      row.basis = 'Historical evidence'
    }
    row.description = [
      row.description,
      f.precision,
      f.evidence,
      f.exerciseRpe != null && 'Exercise RPE ' + f.exerciseRpe,
      f.sessionRpe != null && 'Session RPE ' + f.sessionRpe,
      'Revision ' + f.revision,
    ]
      .filter(Boolean)
      .join(' · ')
  } else row = observe(key, source)
  const d = row.source.details
  if (source.category !== 'benchmark' && !d.sessionStatus) {
    row.values = {}
    row.note = 'Missing completion evidence'
  } else if (d.sessionStatus && d.sessionStatus !== 'completed') {
    row.values = {}
    row.note = 'Excluded · ' + d.sessionStatus
  } else {
    const exclusion = excludedContext(d)
    if (exclusion) {
      row.values = {}
      row.note = 'Excluded · ' + exclusion
    }
  }
  return row
}

// Group split working sets within the same session and comparable series.
function exposureOf({ source: { details: d, id } }: Observation) {
  if (d.exposure) return JSON.stringify(['import', d.exposure])
  return d.sessionId && d.occurrenceId
    ? JSON.stringify([d.sessionId, d.setOrdinal ? 'working sets' : d.occurrenceId])
    : id
}

// Inputs follow the shared reader's newest-first order, including same-day ties.
export function strengthTrends(key: string, records: TrainingHistoryItem[], start?: string) {
  key = canonicalKey(key)
  const groups = new Map<string, Observation[]>()
  for (const source of records) {
    const row = actualRow(key, source)
    const d = row.source.details
    const equipment = String(d.equipment ?? (key === 'bench-press' && row.basis === 'Total load' ? 'Barbell' : ''))
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase()
    const identity = JSON.stringify([equipment, row.basis, ...(d.variant ? [d.variant] : [])])
    const group = groups.get(identity) ?? []
    group.push(row)
    groups.set(identity, group)
  }
  return Array.from(groups, ([identity, all]) => {
    const rows = all.filter((r) => !start || r.source.date >= start)
    const d = all[0].source.details
    const label =
      [
        d.equipment ?? (key === 'bench-press' && all[0].basis === 'Total load' ? 'Barbell' : ''),
        d.variant,
        all[0].basis,
      ]
        .filter(Boolean)
        .join(' · ') || 'Unspecified'
    const metric = (Object.keys(metrics) as Metric[]).find((m) => rows.some((r) => r.values[m] != null))
    const observations = new Map<string, Point>()
    if (metric)
      for (const row of all) {
        const value = row.values[metric]
        if (value == null) continue
        const { id, date } = row.source
        const exposure = exposureOf(row)
        const current = observations.get(exposure)
        if (!current || value > current.value) observations.set(exposure, { id, date, value })
      }
    const chronological = [...observations.values()].reverse()
    const points = chronological.filter((p) => !start || p.date >= start)
    const baseline = start ? chronological.filter((p) => p.date <= start).at(-1) : undefined
    return {
      identity,
      label,
      rows,
      metric,
      axis: metric && metrics[metric],
      points,
      baseline,
      available: new Set(rows.map(exposureOf)).size,
    }
  })
    .filter((t) => t.rows.length)
    .sort(
      (a, b) =>
        Number(b.metric === 'estimate') - Number(a.metric === 'estimate') || b.points.length - a.points.length,
    )
}
