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

import { imported } from '../lib/training/cardio/read'
import { fitMetrics, type Exposure } from '../lib/training/cardio/report'
import { report } from '../lib/training/cardio/aggregate'
test('historical projection separates actual dates from prediction anchors and uses comparable prior baseline', () => {
  const fact = (n: number, evidence: string) => ({
    id: '' + n,
    at: new Date(start + n * 86400000),
    verification_status: 'verified',
    performance: {
      version: 'actual-v1',
      equipment: 'outdoor track',
      exposure: 'e' + n,
      originalKey: 'run',
      ordinal: 1,
      revision: 1,
      anchor: 'recorded',
      status: 'completed',
      context: 'event',
      precision: 'exact',
      evidence,
      interval: {
        rpe: 10,
        metrics: [
          { metric: 'distance', unit: 'km', value: 5 },
          { metric: 'duration', unit: 's', value: 1200 + n },
        ],
      },
    },
  })
  const rows = imported(
    [
      fact(0, 'continuous maximal race'),
      fact(2, 'race'),
      fact(3, 'not a maximal continuous race'),
      fact(5, 'continuous maximal race'),
    ],
    'run',
    'UTC',
  )
  const r = report(rows, 'run', '2026-01-03', '2026-01-04')
  assert.deepEqual(
    r.history.map((x) => x.date),
    ['2026-01-04', '2026-01-03'],
  )
  assert.equal(r.predictions.length, 1)
  assert.equal(r.predictions[0].ageDays, 3)
  assert.equal(r.trends[0].baseline?.date, '2026-01-03')
  assert.equal(report(rows, 'run', '2026-01-02', '2026-01-04').trends[0].baseline?.date, date)
})
test('paired lap boundaries use watch time with machine distance and sparse HR remains unavailable', () => {
  const watch = recording(),
    machine = recording()
  const origin = (origin: 'peloton_import' | 'garmin_device') => ({
    origin,
    listManufacturer: null,
    fitManufacturer: null,
  })
  watch.recording = origin('garmin_device')
  machine.recording = origin('peloton_import')
  watch.modality = machine.modality = 'run'
  machine.sensors = {
    columns: ['timestampUtc', 'distanceMeters'],
    units: ['UTC', 'm'],
    samples: Array.from({ length: 61 }, (_, i) => [iso(i), 3 * i]),
  }
  watch.sensors = {
    columns: ['timestampUtc', 'heartRateBpm'],
    units: ['UTC', 'bpm'],
    samples: [
      [iso(0), 120],
      [iso(60), 140],
    ],
  }
  watch.laps = [0, 20, 40].map((n, index) => ({
    index,
    startUtc: iso(n),
    endUtc: iso(n + 20),
    intensity: 'interval',
    metrics: [{ field: 'timerSeconds', value: 20, unit: 's', nativeField: 'totalTimerTime', nativeUnit: 's' }],
  }))
  const exposure = (): Exposure => ({
    id: 'paired',
    date,
    at: start,
    sport: 'run',
    setup: 'Tread',
    source: 'synthetic',
    notes: [],
    metrics: [],
  })
  const e = exposure()
  fitMetrics(e, [watch, machine], [])
  assert.equal(e.metrics.find((m) => m.duration === 60)?.value, 3)
  assert.equal(e.metrics.find((m) => m.title.startsWith('Work mean'))?.value, 3)
  assert.equal(e.metrics.find((m) => m.title.startsWith('Repeatability'))?.value, 0)
  assert.equal(e.stable, undefined)
  watch.laps[0].metrics[0].value = 15
  const partial = exposure()
  fitMetrics(partial, [watch, machine], [])
  assert.equal(
    partial.metrics.find((m) => m.title.startsWith('Repeatability')),
    undefined,
  )
})

test('only explicitly identified stable main laps can support durability and only with continuous watch HR', () => {
  const watch = recording(),
    machine = recording()
  watch.recording = { origin: 'garmin_device', fitManufacturer: 1, listManufacturer: null }
  machine.recording = { origin: 'peloton_import', fitManufacturer: 340, listManufacturer: null }
  watch.endUtc = machine.endUtc = iso(1200)
  machine.sensors.samples = Array.from({ length: 1201 }, (_, i) => [iso(i), 180])
  watch.sensors = {
    columns: ['timestampUtc', 'heartRateBpm'],
    units: ['UTC', 'bpm'],
    samples: Array.from({ length: 1201 }, (_, i) => [iso(i), i < 600 ? 135 : 145]),
  }
  watch.laps = [
    {
      index: 0,
      intensity: 'active',
      startUtc: iso(0),
      endUtc: iso(1200),
      metrics: [{ field: 'timerSeconds', value: 1200, unit: 's', nativeField: 'totalTimerTime', nativeUnit: 's' }],
    },
  ]
  const read = (notes: string) => {
    const e: Exposure = {
      id: 'paired',
      date,
      at: start,
      sport: 'bike',
      setup: 'Peloton',
      source: 'synthetic',
      notes: [],
      metrics: [],
    }
    fitMetrics(e, [watch, machine], [], notes)
    return e
  }
  assert.equal(read('hard class').stable, undefined)
  assert.ok(read('steady main effort').stable?.durability)
  watch.sensors.samples.splice(200, 10)
  assert.equal(read('steady main effort').stable, undefined)
})

import type { TrainingDatabase, Queryable } from '../lib/training/database'
import { readCardio } from '../lib/training/cardio/read'
test('completed manual actuals retain numeric occurrence identity and precedence without creating synthetic workouts or trials', async (t) => {
  const subject = 'synthetic-manual'
  const env = { AUTH0_ALLOWED_SUB: subject, STUNNA_ENABLED: 'true', GARMIN_MCP_ENABLED: 'true' }
  for (const [key, value] of Object.entries(env)) {
    const prior = process.env[key]
    t.after(() => {
      if (prior === undefined) delete process.env[key]
      else process.env[key] = prior
    })
    process.env[key] = value
  }
  const actual = {
    source: 'user_reported',
    rpe: null,
    metrics: [
      { metric: 'duration', value: 1200, unit: 's' },
      { metric: 'distance', value: 5, unit: 'km' },
    ],
  }
  const session = {
    id: 'run',
    at: new Date(start),
    report_day: new Date(start + 86400000).toISOString().slice(0, 10),
    kind: 'run',
    status: 'completed',
    entries: [actual] as unknown[],
    records: [] as SourceEvidence[],
    snapshot: {} as Record<string, unknown>,
  }
  const db: TrainingDatabase = {
    transaction: async (sub, work) => {
      assert.equal(sub, subject)
      return work({
        query: async (sql: string) => ({
          rows: sql.includes('FROM stunna.athletes')
            ? [{ id: 'athlete', time_zone: 'UTC' }]
            : sql.includes('AS entries')
              ? [session]
              : [],
        }),
      } as Queryable)
    },
  }
  const read = () =>
    readCardio(
      { subject, source: 'browser', scopes: ['training.read'] },
      { sport: 'run', range: 'all' },
      () => db,
      () => new Date(start + 86400000),
    )
  const manual = await read()
  assert.equal(manual.trends[0].points[0].date, session.report_day)
  assert.deepEqual(
    manual.trends.map((t) => t.points[0].value),
    [5000, 1200, 5000 / 1200],
  )
  assert.equal(manual.predictions.length, 0)
  assert.equal(manual.history[0].stable, undefined)
  session.status = 'in_progress'
  assert.equal((await read()).trends.length, 0)
  session.status = 'completed'
  const fit = recording()
  fit.modality = 'run'
  fit.endUtc = iso(1200)
  fit.recording = { origin: 'garmin_device', fitManufacturer: 1, listManufacturer: null }
  fit.summary = ['elapsedSeconds', 'timerSeconds', 'distanceMeters'].map((field, i) => ({
    field,
    value: i === 2 ? 6000 : 1200,
    unit: i === 2 ? 'm' : 's',
    nativeField: field,
    nativeUnit: 'native',
  }))
  session.records = [fit]
  session.entries = [{ actual, occurrence: 'a', revision: 2, entry: 'current' }]
  const slots = ['a', 'b'].map((id, i) => ({
    id,
    exercise: 0,
    key: 'track',
    type: 'interval',
    block: 0,
    segment: i,
    repeat: 0,
  }))
  session.snapshot = {
    occurrences: slots.slice(0, 1),
    exercises: [{ intervalBlocks: [{ segments: [{ modality: 'run' }, { modality: 'run' }] }] }],
  }
  const paired = await read()
  assert.equal(paired.history.length, 1)
  assert.equal(paired.trends.find((t) => t.metric.unit === 'm')?.metric.value, 5000)
  assert.ok(!paired.trends.some((t) => t.metric.value === 6000))
  assert.ok(paired.history[0].notes.some((n) => n.includes('6000 m')))
  assert.deepEqual(paired.trends[0].metric.logged, { occurrence: 'a', revision: 2, entry: 'current' })
  session.records = []
  session.snapshot.occurrences = slots
  session.entries.unshift({ actual, occurrence: 'b', revision: 1, entry: 'other' })
  const multiple = await read()
  assert.deepEqual(
    multiple.trends.filter((t) => t.metric.unit === 'm').map((t) => t.metric.logged?.occurrence),
    ['a', 'b'],
  )
  assert.ok(!multiple.trends.some((t) => t.metric.value === 10000 || t.metric.duration))
  assert.equal(multiple.history.length, 1)
})

test('reviewed native windows require contiguous recorded output and the same device revision', async () => {
  const { reviewedPower } = await import('../lib/training/cardio/native-power')
  const { reviewedEvidence } = await import('../lib/training/cardio/coverage')
  const r = recording()
  const input = {
    id: 1,
    sha256: r.contentSha256,
    elapsed: 60,
    timer: 60,
    samples: r.sensors.samples.map(([t, w]) => [Date.parse(String(t)) / 1000, w] as [number, number]),
  }
  const duration = [{ metric: 'duration' as const, unit: 's' as const, value: 60 }]
  const power = reviewedPower(input, iso(0), duration)
  assert.equal(power.windows[0].mean, 100)
  assert.throws(() => reviewedPower({ ...input, timer: 58 }, iso(0), duration))
  assert.equal(reviewedPower({ ...input, samples: input.samples.slice(1) }, iso(0), duration).windows.length, 0)
  r.coverage.sampleIntervalSeconds = 30
  assert.equal(demonstrated(reviewedEvidence(r, { power }))[0].mean, 100)
  assert.deepEqual(demonstrated(reviewedEvidence({ ...r, contentSha256: 'replacement' }, { power })), [])

  r.recording = { origin: 'garmin_device', fitManufacturer: 1, listManufacturer: null }
  const bounds = { sha256: r.contentSha256, firstUtc: iso(0), lastUtc: iso(60) }
  const onlyBounds = reviewedEvidence(r, { bounds })
  assert.deepEqual(onlyBounds.recordBounds, { firstUtc: iso(0), lastUtc: iso(60) })
  assert.equal(onlyBounds.powerWindows, undefined)
  const both = reviewedEvidence(r, { bounds, power })
  assert.deepEqual(both.recordBounds, onlyBounds.recordBounds)
  assert.equal(demonstrated(both)[0]?.mean, 100)
  assert.deepEqual(reviewedEvidence(r, { bounds, power: { ...power, source: 'garmin:2' } }), onlyBounds)
  assert.deepEqual(reviewedEvidence(r, { bounds, power: { ...power, sha256: 'old' } }), onlyBounds)
  assert.deepEqual(
    reviewedEvidence(r, { bounds: { ...bounds, sha256: 'old' }, power }),
    reviewedEvidence(r, { power }),
  )
  assert.equal(reviewedEvidence({ ...r, modality: 'run' }, { bounds, power }).powerWindows, undefined)
  assert.equal(r.recordBounds, undefined)
  assert.equal(r.powerWindows, undefined)
})

test('reviewed historical running laps match the same live aggregate and reject stale evidence', async () => {
  const { nativeRun, reviewedRun } = await import('../lib/training/cardio/native-laps')
  const { normalizeActual } = await import('../lib/training/canonical')
  const sha256 = 'b'.repeat(64)
  const ctx = {
    sport: 'run' as const,
    environment: 'indoor' as const,
    phase: 'steady' as const,
    mainLaps: { sha256, indices: [1, 2] },
  }
  const r = nativeRun.parse({
    id: 42,
    sha256,
    sport: 'running',
    origin: 'garmin_device',
    start: iso(0),
    elapsed: 1200,
    timer: 1200,
    laps: [0, 1, 2, 3].map((index) => ({
      index,
      start: iso(index * 300),
      end: iso(index * 300 + 300),
      seconds: 300,
      bpm: 140,
      mps: index + 1,
      intensity: index === 1 ? 'warmup' : null,
    })),
  })
  const check = (input: typeof r) => reviewedRun(input, ctx, iso(0), 1200)
  const projection = check(r)
  assert.deepEqual(projection.used, [2])
  assert.equal(projection.speed, 3)
  for (const change of [
    { sha256: 'a'.repeat(64) },
    { timer: 1190 },
    { laps: r.laps.slice(0, 2) },
    ...[
      { bpm: null },
      { bpm: 146 },
      { mps: null },
      { intensity: 'recovery' },
      { seconds: 299 },
      { end: iso(895) },
    ].map((p) => ({ laps: r.laps.map((l) => (l.index === 2 ? { ...l, ...p } : l)) })),
  ])
    assert.throws(() => check({ ...r, ...change }))
  const interval = { rpe: null, metrics: [{ metric: 'duration', unit: 's', value: 1200 }] }
  const normalized = normalizeActual('run', { ...interval, source: 'user_reported' })
  assert.ok(normalized?.kind === 'interval')
  const fact = {
    id: 'import',
    at: new Date(start),
    verification_status: 'verified',
    normalized: { ...normalized, recording: projection },
    performance: {
      version: 'actual-v1',
      originalKey: 'run',
      exposure: 'workout',
      revision: 1,
      ordinal: 1,
      anchor: 'recorded',
      status: 'completed',
      context: 'training',
      precision: 'exact',
      interval,
      cardio: ctx,
    },
  }
  const rows = imported([fact], 'run', 'UTC')
  const live: Exposure = {
    id: 'live',
    date,
    at: start,
    sport: 'run',
    setup: 'Treadmill',
    source: 'watch',
    notes: [],
    metrics: [],
  }
  const watch = recording()
  watch.contentSha256 = sha256
  watch.modality = 'run'
  watch.recording = { origin: 'garmin_device', fitManufacturer: 1, listManufacturer: null }
  watch.laps = r.laps.map((l) => ({
    index: l.index,
    startUtc: l.start,
    endUtc: l.end,
    intensity: l.intensity ? 'warmup' : undefined,
    metrics: ['timerSeconds', 'avgSpeedMetersPerSecond', 'avgHeartRateBpm'].map((field, i) => ({
      field,
      value: [l.seconds, l.mps, l.bpm][i],
      unit: ['s', 'm/s', 'bpm'][i],
      nativeField: field,
      nativeUnit: 'native',
    })),
  }))
  fitMetrics(live, [watch], [], '', ctx)
  const value = (e: Exposure) => e.metrics.find((m) => m.title === 'Native lap near 140 bpm')?.value
  assert.equal(value(live), 3)
  assert.equal(value(rows[0]), value(live))
  assert.equal(value(imported([{ ...fact, verification_status: 'unverified' }], 'run', 'UTC')[0]), undefined)
})
