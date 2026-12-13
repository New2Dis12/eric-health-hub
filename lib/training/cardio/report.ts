import { positive, relativePower, rowTimes, type Mass, type Sport, type Trial, actualValues } from './capacity'
import { aerobic, repeatability, series, type Rep, type Span } from './windows'
import type { SourceEvidence, SourceMeasurement } from '../source-evidence-models'
import { setting, qualify, type Context } from './context'
import { demonstrated } from './windows'

export type Category = 'Capacity' | 'Aerobic' | 'Intervals' | 'Benchmarks'
export type Metric = {
  category: Category
  title: string
  value: number
  unit: string
  basis: string
  lower?: boolean
  duration?: number
  logged?: { occurrence?: string; entry?: string; revision?: number }
}
export type Exposure = {
  id: string
  date: string
  at: number
  sport: Sport
  setup: string
  source: string
  notes: string[]
  metrics: Metric[]
  links?: string[]
  recorded?: boolean
  excluded?: string
  originalKeys?: string[]
  actuals?: { label: string; metrics: { value: number | null; unit: string; metric: string }[] }[]
  trial?: Trial
  hydrate?: boolean
  stable?: NonNullable<ReturnType<typeof aerobic>>
}
export function add(
  e: Exposure,
  category: Category,
  title: string,
  value: number | null | undefined,
  unit: string,
  basis: string,
  lower = false,
  duration?: number,
) {
  if (typeof value === 'number' && Number.isFinite(value))
    e.metrics.push({ category, title, value, unit, basis, lower, duration })
}
const get = (rows: SourceMeasurement[], key: string) => rows.find((m) => m.field === key)?.value
export function summary(e: Exposure, v: ReturnType<typeof actualValues>, source: string, continuous: boolean) {
  const { seconds, meters, mps, watts, spm, rpm } = v
  add(e, 'Capacity', 'Distance', meters, 'm', source)
  add(e, 'Capacity', 'Elapsed time', seconds, 's', source)
  if (e.sport !== 'bike' && positive(mps)) add(e, 'Capacity', 'Average speed', mps, 'm/s', source)
  if (e.sport !== 'run') add(e, 'Capacity', 'Average power', watts, 'W', source)
  if (e.sport === 'bike') add(e, 'Capacity', 'Cadence', rpm, 'rpm', source)
  if (e.sport !== 'row') return
  add(e, 'Capacity', 'Stroke rate', spm, 'spm', source)
  const row = continuous && positive(meters) && positive(seconds) ? rowTimes(meters, seconds) : null
  if (!row) return
  add(e, 'Capacity', '500 m split', row.split, 's/500 m', 'Derived from elapsed time and distance', true)
  for (const d of row.distances)
    add(
      e,
      'Benchmarks',
      d.distance + ' m · ' + d.kind,
      d.seconds,
      's',
      d.kind === 'measured' ? source : 'Constant observed split only',
      true,
    )
}
function mean(rows: Span[], start: number, end: number) {
  let sum = 0,
    time = 0
  for (const r of rows) {
    const length = Math.max(0, Math.min(r.end, end) - Math.max(r.start, start))
    sum += length * r.value
    time += length
  }
  return time > 0 && Math.abs(time - (end - start)) < 0.001 ? sum / time : null
}
export function intervals(e: Exposure, reps: Rep[], hr: Span[]) {
  for (const group of repeatability(reps, hr)) {
    const first = group.rows[0],
      key =
        first.format + ' · ' + (first.meters ? first.meters + ' m' : Math.round(first.end - first.start) + ' s')
    const unit = e.sport === 'bike' ? 'W' : 'm/s'
    const basis = group.n + ' verified work reps · ' + key
    if (e.sport === 'row' && positive(group.weightedMean))
      add(e, 'Intervals', 'Work interval split · ' + key, 500 / group.weightedMean, 's/500 m', basis, true)
    add(e, 'Intervals', 'Work mean · ' + key, group.weightedMean, unit, basis)
    add(e, 'Intervals', 'Repeatability CV · ' + key, group.cv, '%', basis, true)
    add(e, 'Intervals', 'Decline · ' + key, group.decline, '%', basis, true)
    for (const r of group.rows) {
      e.notes.push(
        'Work ' +
          r.id +
          ' · ' +
          r.output!.toFixed(2) +
          ' ' +
          unit +
          (r.cadence != null ? ' · ' + r.cadence.toFixed(1) + (e.sport === 'row' ? ' spm' : ' cycles/min') : '') +
          (r.hrRecovery != null ? ' · HR recovery ' + r.hrRecovery + ' bpm (' + r.recoveryMode + ')' : ''),
      )
    }
  }
}
export function fitMetrics(
  e: Exposure,
  records: SourceEvidence[],
  masses: Mass[],
  notes = '',
  ctx?: Context,
  planned?: Trial['protocol'],
) {
  const watch = records.find((r) => r.recording?.origin === 'garmin_device')
  const machine = records.find((r) => r.recording?.origin === 'peloton_import')
  const external = machine ?? watch
  if (!external) return
  const bike = e.sport === 'bike'
  const flags = notes
    .toLowerCase()
    .split(/\r?\n/)
    .map((line) => line.trim())
  const setup = flags.find((line) => /^setup: [a-z0-9 %.+-]{1,64}$/.test(line))
  const outdoor = flags.includes('outdoor'),
    indoor = !!machine || flags.includes('indoor')
  e.setup = setting(
    e.sport,
    [outdoor ? 'outdoor' : '', indoor ? 'indoor' : '', external.subSport].join(' '),
    ctx ?? (setup ? { sport: e.sport, setup: setup.slice(7) } : undefined),
    !!machine,
  )
  const field = (k: string) => get(external.summary, k) ?? null
  const sec = field('elapsedSeconds'),
    timer = field('timerSeconds'),
    meters = field('distanceMeters'),
    cadence = field('avgCadenceCyclesPerMinute')
  const paused = timer !== null && sec !== null && Math.abs(sec - timer) > 0.001
  const speed =
    field('avgSpeedMetersPerSecond') ?? (!paused && positive(sec) && positive(meters) ? meters / sec : null)
  summary(
    e,
    { seconds: sec, meters, mps: speed, watts: field('avgPowerWatts'), rpm: cadence, spm: cadence },
    machine ? 'Peloton FIT summary' : 'Garmin FIT summary',
    !paused && positive(timer),
  )
  if (
    !paused &&
    positive(timer) &&
    positive(sec) &&
    indoor !== outdoor &&
    !flags.some((line) =>
      /\b(partial|unverified|estimated|mixed|unreliable|paused|not|non|unconfirmed|interrupted)\b/.test(line),
    )
  ) {
    const test = flags.find((line) =>
      /^continuous (near[- ])?maximal (race|time trial|20 min ftp test)$/.test(line),
    )
    if (
      test &&
      ((bike && test.endsWith('ftp test')) ||
        (e.sport === 'run' && !test.endsWith('ftp test') && positive(meters)))
    )
      e.trial = {
        sport: e.sport,
        date: e.date,
        id: e.id,
        setup: e.setup,
        start: e.at,
        continuous: true,
        verified: true,
        environment: indoor ? 'indoor' : 'outdoor',
        protocol: bike ? '20 min FTP test' : test.endsWith('race') ? 'race' : 'time trial',
        effort: test.includes('near') ? 'near-maximal' : 'maximal',
        seconds: sec,
        meters: meters ?? undefined,
        meanWatts: field('avgPowerWatts') ?? undefined,
      }
  }
  if (ctx) {
    e.trial =
      !paused && positive(timer)
        ? qualify(e, { meters, seconds: sec, watts: field('avgPowerWatts') }, ctx, planned)
        : undefined
  }
  if (watch)
    add(e, 'Aerobic', 'Average heart rate', get(watch.summary, 'avgHeartRateBpm'), 'bpm', 'Garmin session summary')
  for (const window of demonstrated(external)) {
    const duration = window.seconds
    const label = duration < 60 ? duration + ' s' : duration / 60 + ' min'
    const basis = 'Demonstrated · ' + window.basis + ' · ' + new Date(window.start * 1000).toISOString()
    add(e, 'Capacity', label + (bike ? ' power' : ' speed'), window.mean, window.unit, basis, false, duration)
    if (bike) {
      const rel = relativePower(window.mean, e.at, e.date, masses)
      if (rel)
        add(e, 'Capacity', label + ' relative power', rel.wattsPerKg, 'W/kg', basis + ' · mass ' + rel.mass.date)
    } else
      e.notes.push(
        label + ' · ' + (window.mean * duration).toFixed(1) + ' m · ' + (1000 / window.mean).toFixed(1) + ' s/km',
      )
  }
  if (paused) e.notes.push('Timer pause · continuous windows unavailable')
  if (!watch) {
    e.notes.push('No primary watch HR')
    return
  }
  const hr =
    watch.coverage.samplesTruncated || watch.coverage.sampleIntervalSeconds !== 1
      ? []
      : series(watch, 'heartRateBpm')
  const output = series(external, bike ? 'powerWatts' : 'speedMetersPerSecond')
  const hrPower = e.sport === 'row' ? series(external, 'powerWatts') : undefined
  const distance = bike ? [] : series(external, 'distanceMeters')
  const cycles = series(external, 'cadenceCyclesPerMinute')
  const reps: Rep[] = []
  let matchedTime = 0,
    matchedOutput = 0
  const steady = ctx ? ctx.phase === 'steady' : flags.includes('steady main effort')

  const format = watch.laps
    .map((l) => (l.intensity === 'interval' ? 'W' : l.intensity === 'recovery' ? 'R' : ''))
    .join('')
  for (const lap of watch.laps) {
    const mainLap = ctx?.mainLaps
      ? ctx.mainLaps.sha256 === watch.contentSha256 &&
        ctx.mainLaps.indices.includes(lap.index) &&
        (!lap.intensity || lap.intensity === 'active')
      : lap.intensity === 'active'
    const start = Date.parse(lap.startUtc ?? '') / 1000,
      end = Date.parse(lap.endUtc ?? '') / 1000
    const active = get(lap.metrics, 'timerSeconds'),
      pulse = get(lap.metrics, 'avgHeartRateBpm')
    const label = 'Garmin lap ' + (lap.index + 1) + ' · ' + (lap.intensity ?? 'unclassified')
    e.notes.push(
      label +
        (positive(active) ? ' · ' + active + ' s timer' : '') +
        (end > start ? ' · ' + (end - start) + ' s elapsed' : '') +
        (positive(pulse) ? ' · ' + pulse + ' bpm' : ''),
    )
    if (
      !(end > start) ||
      !positive(active) ||
      Math.abs(active - (end - start)) > 1 ||
      watch.coverage.lapsTruncated
    )
      continue
    const dense = !external.coverage.samplesTruncated && external.coverage.sampleIntervalSeconds === 1
    const wattsOrSpeed = dense ? (mean(output, start, end) ?? mean(distance, start, end)) : null
    // A recorded lap mean is an aggregate. Require the same clock on both
    // devices or a complete machine series covering the watch lap.
    const aligned =
      external === watch
        ? lap
        : external.laps.find(
            (l) =>
              l.startUtc === lap.startUtc && l.endUtc === lap.endUtc && get(l.metrics, 'timerSeconds') === active,
          )
    const lapOutput = aligned ? get(aligned.metrics, bike ? 'avgPowerWatts' : 'avgSpeedMetersPerSecond') : null
    const distanceMeters = aligned ? get(aligned.metrics, 'distanceMeters') : null
    const measured =
      wattsOrSpeed ?? lapOutput ?? (!bike && positive(distanceMeters) ? distanceMeters / active : null)
    // Row work splits use speed, but comparable-HR performance requires actual watts.
    const hrOutput = hrPower
      ? ((dense ? mean(hrPower, start, end) : null) ?? (aligned ? get(aligned.metrics, 'avgPowerWatts') : null))
      : measured
    if (
      mainLap &&
      steady &&
      !paused &&
      active >= 300 &&
      positive(pulse) &&
      Math.abs(pulse - 140) <= 5 &&
      hrOutput != null &&
      Number.isFinite(hrOutput) &&
      hrOutput >= 0
    ) {
      matchedTime += active
      matchedOutput += hrOutput * active
    }
    if ((lap.intensity === 'interval' || lap.intensity === 'recovery') && measured != null) {
      reps.push({
        start,
        end,
        id: String(lap.index + 1),
        verified: true,
        setup: e.setup,
        format: ctx?.format ?? format,
        ...(e.sport === 'row' && positive(distanceMeters) && { meters: distanceMeters }),
        mode: 'native recovery',
        kind: lap.intensity === 'interval' ? 'hard' : 'recovery',
        output: measured,
        cadence: mean(cycles, start, end) ?? undefined,
      })
    }
    // A generic FIT "active" lap is not evidence of steady work.
    if (
      mainLap &&
      steady &&
      !paused &&
      dense &&
      !watch.coverage.samplesTruncated &&
      !watch.coverage.lapsTruncated &&
      watch.coverage.sampleIntervalSeconds === 1 &&
      external.coverage.sampleIntervalSeconds === 1
    ) {
      const segment = { start, end, verified: true, stable: true, kind: 'steady' as const, setup: e.setup }
      const stable = hrPower
        ? aerobic(hrPower, hr, segment)
        : (aerobic(output, hr, segment) ?? aerobic(distance, hr, segment))
      if (stable && (!e.stable || stable.seconds > e.stable.seconds)) e.stable = stable
    }
  }
  intervals(e, reps, hr)
  if (matchedTime && !(e.stable && Math.abs(e.stable.hr - 140) <= 5))
    add(
      e,
      'Aerobic',
      'Native lap near 140 bpm',
      matchedOutput / matchedTime,
      e.sport === 'run' ? 'm/s' : 'W',
      'Measured lap aggregate · watch HR 135–145 bpm',
    )

  if (!e.stable) e.notes.push('No verified steady main window with continuous watch HR')
  if (e.stable) {
    const a = e.stable
    const basis = 'Synchronized · ' + a.count + ' intervals · ' + Math.round(a.coverage * 100) + '% coverage'
    if (Math.abs(a.hr - 140) <= 5)
      add(e, 'Aerobic', 'Observed near 140 bpm', a.output, e.sport === 'run' ? 'm/s' : 'W', basis)
    if (e.sport === 'run' && Math.abs(a.output - 5.5 * 0.44704) <= 0.2 * 0.44704)
      add(e, 'Aerobic', 'Observed near 5.5 mph', a.hr, 'bpm', basis)
    add(e, 'Aerobic', 'Efficiency', a.efficiency, e.sport !== 'run' ? 'W/bpm' : 'm/s/bpm', basis)
    add(e, 'Aerobic', 'Heart rate drift', a.durability?.drift, '%', basis, true)
    add(e, 'Aerobic', 'Decoupling', a.durability?.decoupling, '%', basis, true)
  }
}
