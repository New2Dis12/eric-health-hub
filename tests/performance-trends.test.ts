import test from 'node:test'
import assert from 'node:assert/strict'
import type { TrainingHistoryItem } from '../lib/training/history'
import { imperial, strengthTrends } from '../lib/training/performance-trends'

function set(
  id: string,
  sessionId: string,
  date: string,
  value: number,
  unit = 'lb',
  basis = 'total',
): TrainingHistoryItem {
  return {
    id,
    date,
    timestamp: date + 'T12:00:00Z',
    timePrecision: 'recorded',
    source: 'browser',
    sourceReference: null,
    category: 'strength_set',
    label: 'Session ' + sessionId,
    details: {
      sessionId,
      occurrenceId: 'one',
      comparisonContext: 'Week ' + id,
      equipment: 'Barbell',
      actual: {
        reps: 6,
        load: { value, unit, basis },
        rpe: 8,
        rpeScale: 'lifting-rpe-rir',
        source: 'user_reported',
      },
    },
  }
}

test('one comparable trend across workout labels, dates and equivalent units, retaining distinct exposures on one day', () => {
  const records = [
    set('a', 'evening', '2026-10-11', 205),
    set('b', 'evening', '2026-10-11', 180),
    set('c', 'morning', '2026-10-11', 90, 'kg'),
    set('d', 'prior', '2026-09-30', 185),
    set('e', 'prior', '2026-09-30', 45, 'lb', 'per_hand'),
  ]
  const separate = set('f', 'prior', '2026-09-30', 180)
  separate.details.equipment = 'Machine'
  const trends = strengthTrends('bench-press', [...records, separate])
  assert.equal(trends.length, 3)
  const trend = trends[0]
  assert.equal(trend.metric, 'estimate')
  assert.deepEqual(
    trend.points.map((p) => p.id),
    ['d', 'c', 'a'],
  )
  assert.equal(trend.rows.length, 4)
  assert.ok(Math.abs(trend.points[2].value - 251.27780407) < 1e-7)
  assert.ok(Math.abs(trend.points[1].value / trend.points[2].value - 90 / 0.45359237 / 205) < 1e-10)
  assert.equal(trends[1].metric, 'load')
  assert.equal(trends[2].metric, 'load')
})

test('unmarked effort, recovery and narrative dates never produce an estimate', () => {
  const unknown = set('a', 'one', '2026-10-11', 150)
  delete (unknown.details.actual as { rpeScale?: string }).rpeScale
  const recovery = set('b', 'two', '2026-10-10', 180)
  recovery.details.purpose = 'Deload'
  const narrative = {
    ...unknown,
    id: 'c',
    category: 'benchmark' as const,
    details: { comparisonContext: '2025-01-01 · 205 lb × 6 at 8' },
  }
  const [recorded, evidence] = strengthTrends('bench-press', [unknown, recovery, narrative])
  assert.equal(recorded.metric, 'load')
  assert.equal(evidence.points.length, 0)
  assert.equal(evidence.rows[0].source.date, '2026-10-11')
  assert.equal(imperial(2.54, 'cm'), 1)
  assert.equal(imperial(0.45359237, 'kg'), 1)
  assert.equal(imperial(185, 'lb'), 185)
  assert.equal(imperial(33, 'in'), 33)
})
