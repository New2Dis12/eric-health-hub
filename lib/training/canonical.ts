import { canonicalKey, predictorKeys } from './identity'
import { actualValues } from './cardio/capacity'
import { intervalActual, strengthActual } from './logging-models'
import { estimateWorkingSet, selectCurve, strengthModelVersion } from './strength-estimate'
import { localTrainingDate } from './context-models'

// A revision-local projection, never a second event. The enclosing immutable
// receipt supplies owner, source ID and revision. Effective status and date
// corrections are joined before series selection, never baked into estimates.
export function imperial(value: number, unit: string) {
  if (unit === 'kg') return value / 0.45359237
  if (unit === 'cm') return value / 2.54
  return value
}
export function measurementPoint(m: {
  normalized?: unknown
  kind: string
  value: number | string
  unit: string
  measured_at: Date | string
  time_zone: string
  id: string
}) {
  const point = m.normalized as
    | { version?: number; id?: string; kind?: string; date?: string; value?: number }
    | undefined
  if (
    point?.version === 1 &&
    point.id === m.id &&
    point.kind === m.kind &&
    point.date &&
    typeof point.value === 'number'
  )
    return { id: m.id, date: point.date, value: point.value }
  return {
    id: m.id,
    date: localTrainingDate(new Date(m.measured_at), m.time_zone),
    value: imperial(Number(m.value), m.unit),
  }
}
export function normalizeActual(originalKey: string, actual: unknown, equipment?: unknown) {
  const key = canonicalKey(originalKey)
  const interval = intervalActual.safeParse(actual)
  if (interval.success)
    return { version: 1 as const, key, kind: 'interval' as const, values: actualValues(interval.data.metrics) }
  const set = strengthActual.safeParse(actual)
  if (!set.success) return
  const { load, reps, rir, rpe, rpeScale } = set.data
  const curve = selectCurve(key, equipment)
  const effort =
    rir != null
      ? { scale: 'rir' as const, value: rir }
      : rpe != null && rpeScale
        ? { scale: rpeScale, value: rpe }
        : null
  const conflict = rir != null && rpeScale && rpe != null && rir !== 10 - rpe
  // Other compound movements share the general curve but retain v1 eligibility.
  const policy = predictorKeys.includes(key) ? strengthModelVersion : 'nuzzo-rir-v1'
  const estimate = conflict ? null : estimateWorkingSet(curve, reps, load, effort, policy)
  const reason = conflict
    ? 'Conflicting reserve records'
    : !curve
      ? 'Recorded progression only for this movement'
      : !effort
        ? 'Set reserve or lifting RPE scale unavailable'
        : !estimate
          ? 'Outside eligible load, effort or repetition range'
          : null
  return {
    version: 1 as const,
    key,
    kind: 'strength_set' as const,
    policy,
    basis: load?.basis ?? null,
    loadLb: load && load.basis !== 'bodyweight' ? imperial(load.value, load.unit) : null,
    reps,
    estimate: estimate
      ? {
          version: estimate.version,
          effectiveReps: estimate.adjustment.effectiveReps,
          lb: imperial(estimate.value, estimate.load.unit),
        }
      : null,
    reason,
  }
}
export type CanonicalActual = NonNullable<ReturnType<typeof normalizeActual>>
