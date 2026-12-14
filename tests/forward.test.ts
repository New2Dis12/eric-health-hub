import test from 'node:test'
import assert from 'node:assert/strict'
import type { SessionSnapshot } from '../lib/training/session'
import type { SourceEvidence } from '../lib/training/source-evidence-models'
import { standaloneCardio } from '../lib/training/standalone-cardio'
import { automaticContext, componentOnly, steadyEvidence } from '../lib/training/cardio/forward'
import { publishingProblem } from '../lib/training/executable'
import { qualify } from '../lib/training/cardio/context'

const segment = (phase: string, durationSeconds: number | null, modality = 'run', label = 'Easy') => ({
  phase,
  durationSeconds,
  modality,
  label,
  targets: [],
  rpe: null,
})
const plan = (...segments: unknown[]) =>
  ({
    kind: 'run',
    title: 'Easy run',
    purpose: 'Steady',
    exercises: [{ key: 'run', name: 'Easy', intervalBlocks: [{ repeat: 1, segments }] }],
  }) as SessionSnapshot
const work = segment('work', 900)
test('legacy cues cannot change primary sport or erase a physical transition', () => {
  const cue = segment('transition', null, 'other', 'Acquire GPS outside')
  const original = plan(cue, work)
  assert.equal(standaloneCardio(original), 'run')
  assert.ok(publishingProblem(original.exercises))
  const timedSetup = plan(work, { ...cue, durationSeconds: 90 })
  assert.equal(standaloneCardio(timedSetup), null)
  assert.ok(publishingProblem(timedSetup.exercises))
  for (const step of [
    { ...cue, label: 'Walk to next station', durationSeconds: 90 },
    { ...cue, label: 'Carry equipment to next station' },
    segment('work', 600, 'row'),
    segment('recovery', 60, 'other'),
  ]) {
    const mixed = plan(work, step)
    assert.equal(standaloneCardio(mixed), null)
    assert.equal(publishingProblem(mixed.exercises), undefined)
  }
  assert.equal(original.exercises[0].intervalBlocks![0].segments.length, 2)
})
test('sparse pinned segments retain sport without manufacturing a dose or changing evidence', () => {
  const legacy = { ...plan({ modality: 'row' }), kind: 'other' as const }
  const before = structuredClone(legacy)
  assert.equal(standaloneCardio(legacy), 'row')
  assert.equal(steadyEvidence(legacy, { ...watch, modality: 'row' }), undefined)
  assert.deepEqual(legacy, before)
  assert.equal(standaloneCardio(plan(work, { modality: 'other' })), null)
  assert.equal(componentOnly(plan(segment('warmup', 300), { ...work, targets: undefined }), 500), false)
})
const iso = (n: number) => new Date(n * 1000).toISOString()
const watch = {
  sourceId: '11',
  contentSha256: 'a'.repeat(64),
  match: { confirmedActivityId: '11' },
  modality: 'run',
  recording: { origin: 'garmin_device' },
  startField: 'session.startTime',
  startUtc: iso(0),
  coverage: { lapsTruncated: false },
  summary: ['elapsedSeconds', 'timerSeconds'].map((field) => ({ field, value: 1500 })),
  laps: [0, 300, 750, 1200].map((t, index) => ({
    index,
    startUtc: iso(t),
    endUtc: iso(t + (index === 1 || index === 2 ? 450 : 300)),
    metrics: [
      { field: 'timerSeconds', value: index === 1 || index === 2 ? 450 : 300 },
      { field: 'avgSpeedMetersPerSecond', value: 2 },
      { field: 'avgHeartRateBpm', value: 140 },
    ],
  })),
} as unknown as SourceEvidence
test('only corroborated main laps survive, never warmup, cooldown or stale evidence', () => {
  const p = plan(segment('warmup', 300), work, segment('cooldown', 300))
  const steady = steadyEvidence(p, watch)
  assert.deepEqual(steady?.mainLaps.indices, [1, 2])
  assert.equal(automaticContext([{ ...watch, steady }], 'run', '')?.phase, 'steady')
  assert.equal(automaticContext([{ ...watch, steady }], 'run', 'Stopped early'), undefined)
  assert.equal(automaticContext([{ ...watch, steady, contentSha256: 'changed' }], 'run', ''), undefined)
  for (const bad of [
    { laps: [] },
    { laps: watch.laps.slice(1, 2) },
    { summary: [] },
    { summary: [watch.summary[0], { ...watch.summary[1], value: 1400 }] },
    { laps: watch.laps.map((l) => ({ ...l, intensity: 'recovery' })) },
  ]) {
    assert.equal(steadyEvidence(p, { ...watch, ...bad }), undefined)
  }
  assert.equal(steadyEvidence(plan(work, segment('recovery', 30), work), watch), undefined)
})
test('intent alone and component distance cannot establish a benchmark', () => {
  const p = plan(segment('warmup', 300), {
    ...work,
    targets: [{ metric: 'distance', unit: 'km', range: { min: 3, max: 3 } }],
  })
  assert.equal(componentOnly(p, 700), true)
  assert.equal(componentOnly(p, 2999), false)
  assert.equal(
    qualify(
      { sport: 'run', setup: 'Outdoor', date: '2026-01-01', at: 0, id: 'x' },
      { seconds: 900, meters: 3000 },
      { sport: 'run', phase: 'whole', continuous: true },
      'time trial',
    ),
    undefined,
  )
})
