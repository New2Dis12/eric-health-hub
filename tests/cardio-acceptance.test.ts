import assert from 'node:assert/strict'
import test from 'node:test'
import { choice, clock, menu, display, selectedSeries } from '../lib/training/cardio/selected'
import { setting, qualify } from '../lib/training/cardio/context'
import { imported } from '../lib/training/cardio/read'
import { report, reconcile } from '../lib/training/cardio/aggregate'
import { fitMetrics, type Exposure } from '../lib/training/cardio/report'
import type { SourceEvidence } from '../lib/training/source-evidence-models'
const make = (day: number, key: string, exposure = key) => ({
  id: key,
  at: new Date(Date.UTC(2026, 8, day, 10)),
  verification_status: 'verified',
  performance: {
    version: 'actual-v1',
    originalKey: key,
    exposure,
    ordinal: 1,
    equipment: 'Peloton Tread+',
    context: 'event',
    status: 'completed',
    precision: 'exact',
    revision: 1,
    anchor: 'recorded',
    cardio: { sport: 'run', phase: 'whole', continuous: true, effort: 'maximal', protocol: 'time trial' },
    interval: {
      rpe: null,
      metrics: [
        { metric: 'distance', unit: 'm', value: 4900 },
        { metric: 'duration', unit: 's', value: 1250 },
      ],
    },
  },
})
const base = (): Exposure => ({
  sport: 'run',
  setup: 'Peloton',
  source: 'Garmin + Peloton',
  id: 'linked',
  date: '2026-09-23',
  at: Date.UTC(2026, 8, 23, 10),
  recorded: true,
  notes: [],
  links: ['linked', 'garmin:12'],
  metrics: [],
})
test('closed menu, sensible defaults, imperial conversions and time carry', () => {
  assert.deepEqual(menu.run, [
    'Estimated 1 mile',
    'Estimated 5K',
    'Estimated 5 mile',
    'Estimated 10K',
    'Pace at comparable HR',
  ])
  assert.deepEqual(menu.bike, [
    '60-second power',
    '5-minute power',
    '20-minute power',
    'Power at comparable HR',
    'Estimated FTP',
  ])
  assert.deepEqual(menu.row, [
    'Estimated 2K',
    '500m split',
    'Power at comparable HR',
    'Work interval split',
    'Estimated 5K',
  ])
  assert.equal(choice('row', 'Estimated FTP'), '500m split')
  assert.equal(choice('run'), 'Estimated 5K')
  assert.equal(choice('bike'), '60-second power')
  assert.equal(display(1609.344, 'm', 'run'), '1 mi')
  assert.equal(display(4.4704, 'm/s', 'run'), '10.00 mph')
  assert.equal(display(300, 'sec/km', 'run'), '08:03/mi')
  assert.equal(display(2, 'W/kg', 'bike'), '0.91 W/lb')
  assert.equal(clock(3599.7), '1:00:00')
  assert.equal(clock(-9), '−00:09')
})
test('comparable imported and new live observations share chronological series, distinct grades stay apart', () => {
  const actuals = imported(
    [make(1, 'treadmill-run'), make(10, 'run-benchmark'), make(18, 'peloton-5k')],
    'run',
    'UTC',
  )
  const e = base()
  e.trial = qualify(
    e,
    { seconds: 1150, meters: 4900 },
    { sport: 'run', phase: 'whole', continuous: true, effort: 'near-maximal' },
    'time trial',
  )
  for (const [start, n, prior] of [
    [undefined, 4, undefined],
    ['2026-09-02', 3, '2026-09-01'],
    ['2026-09-18', 2, '2026-09-18'],
  ] as const) {
    const series = report([...actuals, e], 'run', start, '2026-09-29').series.filter(
      (t) => t.title === 'Estimated 5K',
    )
    assert.equal(series.length, 1)
    assert.equal(series[0].points.length, n)
    assert.equal(series[0].baseline?.date, prior)
  }
  assert.notEqual(setting('run', 'Peloton 3%'), setting('run', 'Peloton 1%'))
  assert.equal(
    qualify(
      e,
      { seconds: 1150, meters: 4900 },
      { sport: 'run', phase: 'partial', continuous: true, effort: 'maximal' },
      'time trial',
    ),
    undefined,
  )
  assert.equal(
    qualify(e, { seconds: 1150, meters: 4900 }, { sport: 'run', phase: 'whole', continuous: true }, 'time trial'),
    undefined,
  )
})
test('explicit exposure and unique measured matches deduplicate, noon dates never auto-match', () => {
  const fact = make(23, 'peloton-run', 'linked')
  const merged = reconcile([base(), ...imported([fact], 'run', 'UTC')])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].trial?.id, 'linked')
  const conflict = base()
  conflict.metrics.push({ category: 'Capacity', title: 'Distance', value: 3500, unit: 'm', basis: 'Recorded' })
  assert.equal(reconcile([conflict, ...imported([fact], 'run', 'UTC')])[0].trial, undefined)
  const other = make(23, 'treadmill')
  const direct = base()
  direct.metrics = imported([other], 'run', 'UTC')[0].metrics
  assert.equal(reconcile([direct, ...imported([other], 'run', 'UTC')]).length, 1)
  other.performance.anchor = 'chicago-noon'
  assert.equal(reconcile([direct, ...imported([other], 'run', 'UTC')]).length, 2)
})
test('native lap aggregate stays separate from sample-based HR, valid zeros preserved, no speculative FTP or rowing estimates', () => {
  const native = {
    modality: 'bike',
    sourceId: 'a',
    recording: { origin: 'garmin_device' },
    summary: [],
    laps: [
      {
        index: 0,
        startUtc: '2026-09-23T10:00:00Z',
        endUtc: '2026-09-23T10:05:00Z',
        intensity: 'active',
        metrics: [
          { field: 'timerSeconds', value: 300 },
          { field: 'avgHeartRateBpm', value: 140 },
          { field: 'avgPowerWatts', value: 0 },
        ],
      },
    ],
    sensors: { columns: [], samples: [], units: [] },
    coverage: { sampleIntervalSeconds: 30 },
  } as unknown as SourceEvidence
  const e = { ...base(), sport: 'bike' as const }
  fitMetrics(e, [native], [], '', { sport: 'bike', environment: 'indoor', phase: 'steady' })
  const r = selectedSeries([e], 'bike', undefined, e.date)
  assert.equal(r.length, 1)
  assert.equal(r[0].kind, 'Lap aggregate')
  assert.equal(r[0].points[0].value, 0)
  assert.equal(e.stable, undefined)
  const row = { ...base(), sport: 'row' as const }
  fitMetrics(row, [{ ...native, modality: 'row' }], [], '', {
    sport: 'row',
    environment: 'indoor',
    phase: 'steady',
  })
  assert.equal(selectedSeries([row], 'row', undefined, row.date)[0].title, 'Power at comparable HR')
  assert.equal(selectedSeries([{ ...base(), sport: 'row' }], 'row', undefined, e.date).length, 0)
})

test('one trial survives auxiliary phases, but multiple main efforts never become one trial', () => {
  const main = make(23, 'peloton-run', 'same')
  main.performance.ordinal = 2
  const warm = make(23, 'run', 'same')
  warm.performance.context = 'warmup'
  warm.performance.equipment = 'Outdoor'
  warm.at = new Date(main.at.getTime() - 300000)
  warm.performance.interval.metrics[0].value = 500
  const recovery = make(23, 'run', 'same')
  recovery.performance.ordinal = 3
  recovery.performance.cardio.phase = 'recovery'
  const rows = imported([warm, main, recovery], 'run', 'UTC')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].actuals?.length, 3)
  assert.equal(rows[0].trial?.meters, 4900)
  assert.equal(rows[0].trial?.start, main.at.getTime())
  assert.equal(rows[0].setup, 'Peloton')
  assert.equal(selectedSeries(rows, 'run', undefined, rows[0].date).length, 4)
  recovery.performance.cardio.phase = 'whole'
  assert.equal(imported([warm, main, recovery], 'run', 'UTC')[0].trial, undefined)
  assert.equal(imported([warm], 'run', 'UTC')[0].trial, undefined)
})
