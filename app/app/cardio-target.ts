import { durationClock as elapsed } from '@/lib/training/duration'
import type { SessionSnapshot } from '@/lib/training/session'
import type { MetricTarget } from '@/lib/training/context-models'

export function hasNumericTarget(target: MetricTarget) {
  return Number.isFinite(target.range?.min) && Number.isFinite(target.range?.max)
}

// Zero is a meaningful value for every other metric. Apply this only
// when choosing columns, so a visible incline column keeps zero cells.
export function enablesColumn(t: MetricTarget) {
  return hasNumericTarget(t) && (t.metric !== 'incline' || t.range!.min !== 0 || t.range!.max !== 0)
}

export function steadyMetrics(exercise: SessionSnapshot['exercises'][number]) {
  const steadyTargets = [...(exercise.targets ?? [])]
  if (
    exercise.target &&
    (exercise.target.unit === 'mph' || exercise.target.unit === 'km/h') &&
    !steadyTargets.some(
      (target) =>
        target.metric === 'speed' &&
        target.unit === exercise.target?.unit &&
        target.range?.min === exercise.target?.value &&
        target.range?.max === exercise.target?.value,
    )
  ) {
    steadyTargets.push({
      metric: 'speed',
      unit: exercise.target.unit,
      range: { min: exercise.target.value, max: exercise.target.value },
    })
  }
  return steadyTargets
}

export const showRange = ({ min, max }: { min: number; max: number }) =>
  min === max ? String(min) : `${min}–${max}`

export function formattedTarget({ range, unit }: MetricTarget, omitUnit = false) {
  if (!range) return ''
  if (unit === 'sec/500m') {
    const splitTime = (seconds: number) => {
      const [whole, fraction] = String(seconds).split('.')
      return /^\d+$/.test(whole) && (!fraction || /^\d+$/.test(fraction))
        ? elapsed(Number(whole)) + (fraction ? `.${fraction}` : '')
        : null
    }
    const start = splitTime(range.min),
      end = splitTime(range.max)
    if (start === null || end === null) return `${showRange(range)} sec/500m`
    const split = range.min === range.max ? start : `${start}–${end}`
    return omitUnit ? split : `${split} /500m`
  }
  return omitUnit ? showRange(range) : `${showRange(range)}${unit === '%' ? '%' : ` ${unit}`}`
}

export function withoutRpe(label: string) {
  return label
    .replace(/\bRPE\s*[:=~]?\s*(?:\d+(?:\.\d+)?(?:\s*(?:[-–—]|to)\s*\d+(?:\.\d+)?)?(?:\/10)?)?/gi, '')
    .trim()
}
