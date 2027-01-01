import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSimulator, displayValue, matchWeighIns } from '../lib/training/checkin-prototype'

const date = '2024-11-03',
  zone = 'America/Chicago'
const weight = {
  at: date + 'T01:15:00.456-05:00',
  source: 'Weight Gurus',
  kind: 'weight',
  unit: 'lb',
  value: 166,
}
const fat = { ...weight, at: '2024-11-03T06:15:00.456Z', kind: 'fat', unit: '%', value: 18.4 }
const match = (...samples: unknown[]) => matchWeighIns({ approved: true, samples }, date, zone)

test('source and local day before selection, separate repeated DST hour, no nearby substitution', () => {
  const later = { ...weight, at: date + 'T01:15:00.456-06:00' }
  const rows = match(
    later,
    weight,
    weight,
    fat,
    { ...weight, source: 'Other', at: date + 'T18:00:00.000Z' },
    { ...weight, at: date + 'T04:59:59.999Z' },
    { ...weight, at: '2024-11-04T06:00:00.000Z' },
    { ...fat, source: 'Other', value: 5 },
    { ...fat, at: date + 'T06:15:00.457Z', value: 6 },
  )
  assert.equal(rows.length, 2)
  assert.equal(rows[0].at, Date.parse(later.at))
  assert.equal(rows[0].fat, null)
  assert.equal(displayValue(rows[1].fat), '18.4%')
  assert.equal(rows[1].lean, null)
  assert.equal(match(fat).length, 0)
})
test('conflicts stay unresolved, precise units retained, display converts only mass', () => {
  const [r] = match(
    weight,
    fat,
    { ...fat, value: 14 },
    { ...weight, kind: 'lean', unit: 'kg', value: 60.01 },
    { ...weight, kind: 'bmi', unit: 'count', value: 21.5 },
  )
  assert.equal(r.fat, null)
  assert.equal(r.lean?.value, 60.01)
  assert.equal(displayValue(r.lean), '132.3 lb')
  assert.equal(displayValue(r.bmi), '21.5')
  assert.equal(match(weight, { ...weight, value: 162 })[0].weight, null)
})
test('decline, malformed, oversized and coarse timestamp packets fail closed', () => {
  for (const packet of [
    { approved: false, samples: [weight] },
    { approved: true, samples: [], url: 'invalid' },
    ...[
      [{ ...weight, value: -1 }],
      [{ ...fat, unit: 'lb' }],
      [{ ...weight, at: date + 'T01:15Z' }],
      Array(201).fill(weight),
    ].map((samples) => ({ approved: true, samples })),
  ]) {
    assert.throws(() => matchWeighIns(packet, date, zone))
  }
})
const begin = { op: 'begin', date, waist: 32 }
test('only a live owner draft can receive one simulated submission and survive interrupted return', () => {
  let now = Date.parse(date + 'T12:00Z')
  const exchange = createSimulator(() => now)
  const owner = (cmd: unknown) => exchange('owner', zone, cmd)
  assert.equal(owner({ ...begin, waist: 0 }), null)
  assert.equal(owner({ ...begin, date: '2024-11-04' }), null)
  const { ref } = owner(begin)!
  const read = { op: 'read', ref }
  const submit = { op: 'approve', ref, approved: true, scenario: 'complete' }
  assert.equal(exchange('other', zone, read), null)
  assert.equal(exchange('other', zone, submit), null)
  assert.equal(exchange('owner', 'UTC', submit), null)
  for (const invalid of [
    { ...submit, approved: false },
    { ...submit, samples: [weight] },
    { ...submit, ref: crypto.randomUUID() },
  ]) {
    owner(invalid)
    assert.equal(owner(read)?.matches, null)
  }
  owner(submit)
  owner({ ...submit, scenario: 'multiple' })
  owner({ op: 'deny', ref })
  assert.equal(owner(read)?.matches?.length, 1)
  assert.equal(owner(read)?.waist, 32)
  now += 300000
  assert.equal(owner(read), null)
  owner(submit)
  assert.equal(owner(read), null)
})
test('denial, replacement, interrupted return and cancellation invalidate old references', () => {
  const exchange = createSimulator()
  const owner = (cmd: unknown) => exchange('owner', zone, cmd)
  const { ref } = owner(begin)!
  owner({ op: 'deny', ref })
  owner({ op: 'approve', ref, scenario: 'complete', approved: true })
  assert.equal(owner({ op: 'read', ref })?.denied, true)
  const fresh = owner(begin)!
  assert.notEqual(ref, fresh.ref)
  assert.equal(owner({ op: 'read', ref }), null)
  owner({ op: 'cancel', ref: fresh.ref })
  assert.equal(owner({ op: 'read', ref: fresh.ref }), null)
})
