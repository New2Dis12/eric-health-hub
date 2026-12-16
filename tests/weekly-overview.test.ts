import assert from 'node:assert/strict'
import test from 'node:test'
import { cardTitle, estimateDuration, recurringTitle, weekLabel } from '../lib/training/planning'
import { legacyOverview } from '../lib/training/legacy-overview'

const block = 'Block 7 · Week 2'
test('remove only one leading prefix verified against both the card and displayed week', () => {
  for (const p of ['B7W2', 'B7 W2', 'B7-W2', 'Block 7 Week 2', 'Block 7 · Week 2']) {
    assert.equal(weekLabel(p + ' — Base'), block)
    assert.equal(cardTitle(p + ' — 5K progression', block, 'B7W2'), '5K progression')
    assert.equal(cardTitle(p + ' Easy row', 'B7W1', block), p + ' Easy row')
    assert.equal(cardTitle(p + ' Easy row', block, ''), p + ' Easy row')
  }
  for (const title of [
    'B7W20 — Upper A',
    'B7W2',
    'B7W2–3 Upper A',
    'B7W2 B8W3 Upper A',
    'Relay B7W2',
    'B7W2A',
    'Week 2: 5K',
  ]) {
    assert.equal(cardTitle(title, block), title)
  }
})

test('exact families preserve named intensity, test distance, kind and mixed composition', () => {
  const target = { kind: 'other', title: 'B7W2 — Easy Row', block }
  const history = [
    'B6W1 Easy row — 3 × 8 min',
    'Block 6 Week 1: Easy row (25 minutes)',
    'B6W1 Hard row — 4 × 7 min',
    'B6W1 Easy row + Upper A',
    'B6W1 Recovery row',
    'B6W2 Easy row',
    'B6W1 Easy row — 5 x 2 min hard',
    'B6W1 Easy row — 45 min',
  ].map((title, i) => ({
    title,
    id: String(i),
    kind: i === 7 ? 'strength' : 'other',
    block: 'Block 6 Week 1',
    seconds: (i === 0 ? 31 : i === 1 ? 40 : 85) * 60,
  }))
  assert.deepEqual(estimateDuration(target, history), { minutes: 35, samples: 2 })
  assert.equal(estimateDuration({ ...target, title: 'Easy row + Lower A' }, history), undefined)
  assert.equal(estimateDuration({ ...target, title: 'Row' }, history), undefined)
  assert.equal(recurringTitle('B7W2 Upper A — 4x6', block), 'upper a')
  assert.notEqual(recurringTitle('5K time trial', block), recurringTitle('10K time trial', block))
  assert.notEqual(recurringTitle('Upper A (deload)', block), recurringTitle('Upper A', block))
})

test('legacy purpose preserves coaching, excludes status and scopes effort', () => {
  const purpose = 'B7W2 — Easy Row — 70 min. RPE 3–4. Keep the stroke smooth. Detailed prescription pending.'
  const intent = legacyOverview(purpose, block)
  assert.equal(intent.title, 'B7W2 — Easy Row')
  assert.equal(intent.intensity, 'RPE 3–4')
  assert.equal(intent.objective, '70 min. RPE 3–4. Keep the stroke smooth.')
  assert.equal(intent.comparable, true)
  const combined = legacyOverview('Upper A + Easy Row. Row RPE 4. Leave two reps in reserve.', block)
  assert.equal(combined.title, 'Upper A + Easy Row')
  assert.equal(combined.intensity, 'Row · RPE 4')
  assert.equal(legacyOverview('Upper A — followed by a 20 minute ride.', block).comparable, false)
  assert.equal(legacyOverview('Workout: Balance practice. Intensity: gentle.', block).intensity, 'gentle')
  for (const value of [
    'Keep moving today.',
    'RPE 11',
    'RPE 9–4',
    'RPE 5 or 8',
    'RPE 7.5. RPE 3.',
    'Do not exceed RPE 8.',
    'Intervals: RPE 6/10 or higher.',
  ]) {
    assert.equal(legacyOverview(value, block).intensity, undefined, value)
  }
})

test('legacy modifiers and extra components never fall back to standalone history', () => {
  for (const text of [
    'Upper A — deload',
    'Upper A — 4x6 deload. Keep the load light.',
    'Upper A: (4 × 6) — heavy.',
    'Easy Row | 3 × 8 min threshold.',
    'Upper A, 4x6 — recovery',
    'Upper A — plus easy rowing',
    'Upper A. Then 15 min easy ride.',
    'Upper A or Lower A',
    'Avoid a hard row.',
    'Upper A — combined with mobility',
  ]) {
    assert.equal(legacyOverview(text, block).comparable, false, text)
  }
  assert.equal(legacyOverview('Upper A — 4x6. Keep the load light.', block).comparable, true)
  assert.equal(legacyOverview('Upper A + Easy Row — RPE 4 (row only).', block).intensity, 'row · RPE 4')
  assert.equal(legacyOverview('Upper A + Easy Row — RPE 4.', block).intensity, undefined)
  assert.equal(legacyOverview('Upper A — Last session RPE 7.', block).intensity, undefined)
  assert.equal(legacyOverview('Upper A — Intensity: hard. RPE 2.', block).intensity, undefined)
})
