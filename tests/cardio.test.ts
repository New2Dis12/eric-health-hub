import test from 'node:test'
import assert from 'node:assert/strict'
import { actualValues, anchors, relativePower, rowTimes, type Trial } from '../lib/training/cardio/capacity'
import { resolve, discover, fullFit, type Recording } from '../lib/training/cardio/coverage'
import {
  best,
  series,
  aerobic,
  reference,
  repeatability,
  type Span,
  type Rep,
} from '../lib/training/cardio/windows'
import { demonstrated } from '../lib/training/cardio/inventory'
import type { SourceEvidence } from '../lib/training/source-evidence-models'

const date = '2026-01-01'
const start = Date.parse(date)
const iso = (s: number) => new Date(start + s * 1000).toISOString()
const trial: Trial = {
  sport: 'run',
  id: 'test',
  date,
  start,
  setup: 'flat',
  environment: 'outdoor',
  protocol: 'race',
  effort: 'maximal',
  continuous: true,
  verified: true,
  seconds: 1200,
  meters: 5000,
}
test('Riegel race distances are anchor observations, newest comparable as-of wins even when slower', () => {
  const newer = { ...trial, date: '2026-01-02', start: start + 86400000, id: 'recent', seconds: 1260 }
  const result = anchors(
    [
      newer,
      trial,
      { ...trial, verified: false },
      { ...trial, continuous: false },
      { ...trial, environment: 'indoor' },
      { ...trial, setup: 'hill' },
      { ...trial, date: '2026-04-01' },
    ],
    'run',
    'flat',
    'outdoor',
    '2026-02-27',
  )
  assert.equal(result.length, 2)
  assert.equal(result[0].stale, true)
  assert.equal(result[1].stale, false)
  assert.equal(result[1].anchor.id, 'recent')
  assert.deepEqual(
    result[0].times.map((x) => x.distance),
    [1609.344, 3218.688, 5000, 8046.72, 10000],
  )
  assert.equal(result[0].times[2].kind, 'measured')
  assert.equal(result[0].times[4].seconds, 1200 * 2 ** 1.06)
})
test('ordinary rides, near-maximal tests and partial protocols cannot establish eFTP', () => {
  const bike: Trial = { ...trial, sport: 'bike', meanWatts: 200, protocol: '20 min FTP test' }
  const result = anchors(
    [bike, { ...bike, effort: 'near-maximal' }, { ...bike, seconds: 1199 }, { ...bike, protocol: 'time trial' }],
    'bike',
    'flat',
    'outdoor',
    date,
  )
  assert.deepEqual(
    result.map((r) => r.watts),
    [190],
  )
})
test('dated confirmed mass excludes later or stale observations and preserves zeros', () => {
  const mass = { at: start, id: 'm', value: 200, unit: 'lb' as const, date }
  assert.equal(relativePower(0, start, date, [mass])?.wattsPerKg, 0)
  assert.equal(
    relativePower(200, start + 28 * 86400000, '2026-01-29', [mass])?.wattsPerKg,
    200 / (200 * 0.45359237),
  )
  assert.equal(relativePower(200, start + 29 * 86400000, '2026-01-30', [mass]), null)
  assert.equal(relativePower(200, start - 1, date, [mass]), null)
})
test('actual units, no substitution of missing measurements or unsupported rowing predictions', () => {
  const v = actualValues([
    { metric: 'distance', unit: 'mi', value: 1 },
    { metric: 'power', unit: 'W', value: 0 },
    { metric: 'duration', unit: 's', value: null },
  ])
  assert.equal(v.meters, 1609.344)
  assert.equal(v.watts, 0)
  assert.equal(v.mps, null)
  const row = rowTimes(1000, 240)!
  assert.equal(row.split, 120)
  assert.equal(row.prediction, null)
  assert.equal(row.distances[1].kind, 'measured')
  assert.deepEqual(row.distances[2], { distance: 2000, kind: 'pace equivalent', seconds: 480 })
  assert.equal(rowTimes(0, 60), null)
})
const rec: Recording = { id: 'a', sport: 'bike', start: 0, end: 100, origin: 'garmin_device' }
const machine: Recording = { ...rec, id: 'b', origin: 'peloton_import' }
test('explicit links deduplicate provider hits and ambiguous candidates never fuse', () => {
  const pair = [
    { ...rec, session: 's' },
    { ...machine, session: 's' },
  ]
  const result = resolve([rec, ...pair, machine])
  assert.equal(result.length, 1)
  assert.equal(result[0].reason, null)
  assert.ok(resolve([rec, machine]).every((g) => g.reason === 'possible pair needs confirmation'))
  assert.ok(resolve([rec, machine, { ...machine, id: 'c' }]).every((g) => g.reason))
  assert.equal(resolve([pair[0], { ...pair[1], start: 11 }])[0].reason, 'inconsistent association')
  assert.ok(resolve([rec, { ...machine, start: 200, end: 300 }]).every((g) => !g.reason))
})
test('provider paging detects repetition, missing terminal cursor and failures', async () => {
  const activities = Array.from({ length: 50 }, (_, i) => ({
    activityId: i + 1,
    activityType: { typeKey: 'running' },
  }))
  const page = { activities, nextOffset: 50 }
  assert.equal(
    (await discover(date, date, async (_, r) => (r?.offset ? { activities: [], nextOffset: null } : page))).reason,
    null,
  )
  assert.match((await discover(date, date, async () => page)).reason!, /repeated/)
  assert.ok((await discover(date, date, async () => ({ ...page, nextOffset: null }))).reason)
  assert.ok(
    (
      await discover(date, date, async () => {
        throw Error()
      })
    ).reason,
  )
})
function recording(): SourceEvidence {
  return {
    version: 1,
    provider: 'garmin',
    format: 'FIT',
    contentSha256: 'digest',
    sourceId: '1',
    retrievedAt: iso(80),
    match: { method: 'confirmed', actor: 'fixture', confirmedActivityId: '1' },
    startField: 'session.startTime',
    startUtc: iso(0),
    endUtc: iso(60),
    summary: [],
    laps: [],
    modality: 'bike',
    coverage: {
      samplesTruncated: false,
      lapsTruncated: false,
      nativeLaps: 0,
      sampleIntervalSeconds: 1,
      records: 61,
      warnings: [],
    },
    sensors: {
      columns: ['timestampUtc', 'powerWatts'],
      units: ['UTC', 'W'],
      samples: Array.from({ length: 61 }, (_, i) => [iso(i), i < 30 ? 200 : 0]),
    },
  }
}
test('native samples keep recorded zero and reject missing or discontinuous windows', () => {
  const fit = recording()
  assert.deepEqual(
    demonstrated(fit).map((x) => x.mean),
    [200, 100],
  )
  fit.sensors.samples[10][1] = null
  assert.equal(best(series(fit, 'powerWatts'), 60), null)
  fit.sensors.samples.splice(2, 12)
  assert.equal(best(series(fit, 'powerWatts'), 50), null)
  fit.coverage.samplesTruncated = true
  assert.deepEqual(demonstrated(fit), [])
  assert.deepEqual(
    best(
      [
        { start: 0, end: 4, value: 5 },
        { start: 4, end: 8, value: 1 },
      ],
      5,
    ),
    { start: 0, end: 5, mean: 4.2 },
  )
})
test('native FIT cursor assembly rejects repeated sample times and changed revisions', async () => {
  const fit = recording()
  const fetchPage = async (_id: number, _freq?: number, _max?: number, offset = 0) => ({
    available: true,
    activityId: 1,
    contentSha256: 'digest',
    fitSessionCount: 1,
    fitRecordCount: 61,
    fitLapCount: 0,
    columns: fit.sensors.columns,
    samples: fit.sensors.samples.slice(offset, offset + 31),
    truncated: !offset,
    nextStartSeconds: offset ? null : 31,
    startSeconds: offset,
    lapStartIndex: 0,
    lapsTruncated: false,
    nextLapStartIndex: null,
    laps: [],
  })
  type Fetch = NonNullable<Parameters<typeof fullFit>[1]>
  assert.equal((await fullFit(fit, fetchPage as unknown as Fetch)).evidence?.sensors.samples.length, 61)
  fit.sensors.samples[31][0] = iso(30)
  assert.ok((await fullFit(fit, fetchPage as unknown as Fetch)).reason)
  assert.ok((await fullFit({ ...fit, contentSha256: 'different' }, fetchPage as unknown as Fetch)).reason)
})
const spans = (a: number, b: number): Span[] =>
  Array.from({ length: 1200 }, (_, i) => ({ start: i, end: i + 1, value: i < 600 ? a : b }))
const steady = { verified: true, stable: true, start: 0, end: 1200, kind: 'steady' as const, setup: 'flat' }
test('synchronized steady coverage, half drift direction and stability gates', () => {
  const heart = spans(100, 110),
    output = spans(3, 3)
  const value = aerobic(output, heart, steady)!
  assert.equal(value.durability?.drift, 10)
  assert.ok(Math.abs(value.durability!.decoupling - 100 / 11) < 1e-8)
  assert.equal(aerobic(spans(3, 4), heart, steady)?.durability, null)
  assert.equal(aerobic(output, heart, { ...steady, kind: 'warmup' }), null)
  assert.equal(aerobic(output, heart, { ...steady, verified: false }), null)
  assert.equal(aerobic(output, heart.slice(6), steady), null)
  assert.equal(
    aerobic(
      output,
      heart.filter((_, i) => i % 6),
      steady,
    ),
    null,
  )
})
test('interpolation requires three exposures and comparable bracketing observations', () => {
  const rows = [120, 130, 150].map((x, i) => ({
    ...aerobic(spans(i + 1, i + 1), spans(x, x), steady)!,
    id: String(i),
    sport: 'run' as const,
  }))
  assert.equal(reference(rows, 'flat', 'run', 'hr')?.interpolation?.value, 2.5)
  assert.equal(reference(rows.slice(1), 'flat', 'run', 'hr')?.interpolation, null)
  assert.equal(reference(rows, 'hill', 'run', 'hr')?.interpolation, null)
  assert.equal(
    reference(
      rows.map((r) => ({ ...r, hr: 110 })),
      'flat',
      'run',
      'hr',
    )?.interpolation,
    null,
  )
})
test('hard reps stay separated by format, with exact 60s recovery from verified boundaries only', () => {
  const reps: Rep[] = [5, 4, 3, 4].map((output, i) => ({
    output,
    id: String(i),
    start: i * 120,
    end: i * 120 + 60,
    verified: true,
    kind: 'hard',
    setup: 'track',
    format: i === 3 ? 'other' : 'repeats',
    mode: 'run',
  }))
  const recovery: Rep = { ...reps[0], kind: 'recovery', start: 60, end: 120, mode: 'walk' }
  const [group, other] = repeatability(
    [...reps, recovery],
    [
      { start: 60, end: 61, value: 155 },
      { start: 120, end: 121, value: 125 },
    ],
  )
  assert.equal(group.rows[0].hrRecovery, 30)
  assert.equal(group.rows[1].hrRecovery, null)
  assert.equal(group.decline, 40)
  assert.equal(group.weightedMean, 4)
  assert.equal(group.cv, (100 * Math.sqrt(2 / 3)) / 4)
  assert.equal(other.cv, null)
})

test('unlocated pause in native summary prevents a continuous capacity claim', () => {
  const fit = recording()
  fit.summary = ['elapsedSeconds', 'timerSeconds'].map((field, i) => ({
    field,
    unit: 's',
    nativeField: field,
    nativeUnit: 's',
    value: 60 - i,
  }))
  assert.deepEqual(demonstrated(fit), [])
})
