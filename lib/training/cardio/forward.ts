import { instructionOnly } from '../executable'
import type { SessionSnapshot } from '../session'
import type { SourceEvidence } from '../source-evidence-models'
import { standaloneCardio } from '../standalone-cardio'
import { intent, type Context } from './context'
import { timedLap } from './native-laps'

// The pinned clock identifies candidate boundaries only. Require a matching
// watch block, including its start, sustained output and actual HR. A shortened
// cooldown does not invalidate a fully recorded main block.
export function steadyEvidence(snapshot: SessionSnapshot, watch: SourceEvidence) {
  const sport = standaloneCardio(snapshot)
  if (
    !sport ||
    watch.modality !== sport ||
    intent(snapshot) ||
    snapshot.exercises.length !== 1 ||
    watch.recording?.origin !== 'garmin_device' ||
    watch.coverage.lapsTruncated ||
    watch.startField !== 'session.startTime' ||
    !watch.startUtc ||
    watch.match.confirmedActivityId !== watch.sourceId
  )
    return
  const exercise = snapshot.exercises[0]
  if (exercise.optional || (exercise.performanceContext && exercise.performanceContext !== 'training')) return
  const blocks = exercise.intervalBlocks ?? []
  if (blocks.some((b) => b.repeat !== 1)) return
  const steps = [...(exercise.warmups ?? []), ...blocks.flatMap((b) => b.segments)].filter(
    (s) => !instructionOnly(s),
  )
  const index = steps.findIndex((s) => s.phase === 'work')
  const work = steps[index]
  if (
    !work?.durationSeconds ||
    work.durationSeconds < 300 ||
    steps.slice(0, index).some((s) => s.phase !== 'warmup' || !s.durationSeconds) ||
    steps.slice(index + 1).some((s) => s.phase !== 'cooldown') ||
    /\b(intervals?|progression|pickups?|sprints?|fartlek|build|race|test)\b/i.test(
      snapshot.title + ' ' + work.label,
    )
  )
    return
  const output = sport === 'run' ? 'speed' : 'power'
  if (
    !work.targets?.some((t) => t.range && (t.metric === output || (sport === 'run' && t.metric === 'pace'))) &&
    !/\b(steady|conversational|easy|endurance)\b/i.test(snapshot.title + ' ' + work.label)
  )
    return
  const elapsed = watch.summary.find((m) => m.field === 'elapsedSeconds')?.value
  const timer = watch.summary.find((m) => m.field === 'timerSeconds')?.value
  const before = steps.slice(0, index).reduce((n, s) => n + s.durationSeconds!, 0)
  const start = Date.parse(watch.startUtc) / 1000 + before
  const end = start + work.durationSeconds
  if (!elapsed || elapsed !== timer || elapsed + 5 < before + work.durationSeconds || !Number.isFinite(start))
    return
  const indices: number[] = []
  let low = Infinity,
    high = 0,
    previous = start,
    covered = 0
  for (const l of watch.laps) {
    const a = Date.parse(l.startUtc ?? '') / 1000,
      b = Date.parse(l.endUtc ?? '') / 1000
    if (b <= start + 5 || a >= end - 5) continue
    if (
      !Number.isFinite(a + b) ||
      Math.abs(a - previous) > 5 ||
      b > end + 5 ||
      (l.intensity && l.intensity !== 'active') ||
      indices.includes(l.index)
    )
      return
    previous = b
    const field = (key: string) => l.metrics.find((m) => m.field === key)?.value
    const active = field('timerSeconds')
    // Two seconds of endpoint quantization can corroborate the block. Only
    // laps passing the stricter shared timing test enter the chart.
    if (!active || active < 300 || b <= a || Math.abs(b - a - active) > 2) continue
    const value = field(sport === 'run' ? 'avgSpeedMetersPerSecond' : 'avgPowerWatts')
    const hr = field('avgHeartRateBpm')
    if (!value || value <= 0 || !hr || hr <= 0) return
    low = Math.min(low, value)
    high = Math.max(high, value)
    if (timedLap(a, b, active)) indices.push(l.index)
    covered += active
  }
  // Require most of the main clock, and reject materially varying lap means.
  if (!indices.length || indices.length > 100 || covered < work.durationSeconds * 0.85 || high > low * 1.1)
    return
  return { version: 1 as const, sport, mainLaps: { sha256: watch.contentSha256, indices } }
}

export function automaticContext(
  records: SourceEvidence[],
  sport: Context['sport'],
  notes: string,
): Context | undefined {
  if (/\b(stopped|skipped|interrupted|partial|paused|intervals?|cut short|pickups?|mixed)\b/i.test(notes))
    return
  const watch = records.find((r) => r.recording?.origin === 'garmin_device')
  const derived = watch?.steady
  if (
    !watch ||
    derived?.version !== 1 ||
    derived.sport !== sport ||
    derived.mainLaps.sha256 !== watch.contentSha256
  )
    return
  return { sport, phase: 'steady', mainLaps: derived.mainLaps }
}

// Reject a component-only recording when the confirmed running benchmark
// has a known main distance. Never replace measured distance with a target.
export function componentOnly(snapshot: SessionSnapshot | undefined, meters: number | undefined) {
  if (!snapshot || !meters || snapshot.kind !== 'run') return false
  const blocks = snapshot.exercises.flatMap((e) => e.intervalBlocks ?? [])
  if (
    !snapshot.exercises.some((e) => e.warmups?.length) &&
    !blocks.some((b) => b.segments.some((s) => s.phase === 'warmup' || s.phase === 'cooldown'))
  )
    return false
  let minimum = 0
  for (const b of blocks)
    for (const s of b.segments) {
      if (s.phase !== 'work' || s.modality !== 'run') continue
      const d = s.targets?.find((t) => t.metric === 'distance')
      if (d?.range)
        minimum += b.repeat * d.range.min * (d.unit === 'mi' ? 1609.344 : d.unit === 'km' ? 1000 : 1)
    }
  return meters < minimum * 0.9
}
