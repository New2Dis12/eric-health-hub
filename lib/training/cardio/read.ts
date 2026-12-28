import { automaticContext, componentOnly } from './forward'
import type { reviewedRun } from './native-laps'
import 'server-only'
import { type CanonicalActual } from '../canonical'
import type { reviewedPower } from './native-power'
import { z } from 'zod'
import { assertSourceAccess, sourceStorageAvailable } from '../source-evidence'
import { getTrainingDatabase } from '../database'
import {
  currentBenchmark,
  currentMeasurement,
  eventJoin,
  historicalStatus,
  modality,
  performed,
  reportingDay,
} from '../effective-history'
import { localTrainingDate, moveTrainingDate } from '../context-models'
import { strategicContext } from '../strategy'
import { observation } from '../observation'
import { intervalActual } from '../logging-models'
import type { TrainingPrincipal } from '../auth'
import type { SourceEvidence } from '../source-evidence-models'
import { actualValues, positive, type Sport, type Mass, version } from './capacity'
import {
  fullFit,
  linked,
  resolve,
  needsDetail,
  recoverDetail,
  reviewedEvidence,
  type DeviceReview,
} from './coverage'
import type { SessionSnapshot } from '../session'
import { add, fitMetrics, summary, intervals, type Exposure } from './report'
import { canonicalKey } from '../identity'
import { cardioContext, qualify, setting, intent, type Context } from './context'
import { report, reconcile } from './aggregate'
import type { Rep } from './windows'

type Stored = CanonicalActual & {
  recording?: ReturnType<typeof reviewedPower> | ReturnType<typeof reviewedRun>
}
type Fact = {
  normalized?: Stored
  source_reference?: string
  id: string
  at: Date
  performance: unknown
  verification_status: string
}
type Saved = {
  report_day: string
  device?: DeviceReview
  context?: unknown
  anchor?: string
  notes: string
  id: string
  at: Date
  kind: string
  status: string
  records: SourceEvidence[]
  snapshot?: SessionSnapshot
  entries: unknown[]
}
export const cardioFields = z.strictObject({
  sport: z.enum(['run', 'bike', 'row']),
  range: z.enum(['four', 'all', 'block']),
  detail: z.uuid().optional(),
})
const sportOf = (key: string): Sport | undefined => {
  const keys = canonicalKey(key).toLowerCase().split(/[-_ ]/)
  if (
    keys.some((k) => ['barbell', 'dumbbell', 'landmine', 'carry', 'ski', 'swim', 'mixed', 'triathlon'].includes(k))
  )
    return
  if (keys.some((k) => ['bike', 'ride', 'cycling'].includes(k))) return 'bike'
  if (keys.some((k) => ['row', 'rowing', 'rower'].includes(k))) return 'row'
  if (keys.some((k) => ['running', 'run', 'treadmill', '5k', '10k'].includes(k))) return 'run'
}
export function imported(rows: Fact[], sport: Sport, zone: string) {
  const grouped = new Map<
    string,
    { e: Exposure; reps: Rep[]; ordinals: Set<number>; mainCount: number; conflict: boolean }
  >()
  for (const row of rows) {
    const parsed = observation.safeParse(row.performance)
    if (!parsed.success) continue
    const f = parsed.data
    if ((f.cardio?.sport ?? sportOf(f.originalKey)) !== sport || !f.interval) continue
    const date = localTrainingDate(new Date(row.at), zone),
      at = new Date(row.at).getTime()
    const id = 'actual:' + f.exposure
    const setup = setting(
      sport,
      [f.equipment, f.variant, f.originalKey, f.evidence].filter(Boolean).join(' '),
      f.cardio,
    )
    if (!grouped.has(id))
      grouped.set(id, {
        e: { id, date, at, sport, setup, source: 'Historical actual', notes: [], metrics: [] },
        reps: [],
        ordinals: new Set(),
        mainCount: 0,
        conflict: false,
      })
    const group = grouped.get(id)!,
      e = group.e
    e.originalKeys = [...new Set([...(e.originalKeys ?? []), f.originalKey])]
    e.links = [...(e.links ?? []), f.exposure, row.id, ...(row.source_reference ? [row.source_reference] : [])]
    if (group.ordinals.has(f.ordinal) || date !== e.date) group.conflict = true
    group.ordinals.add(f.ordinal)
    // Preserve all source ordinals for conflict detection. Only the main
    // observation provides the benchmark clock, setup and matching anchor.
    const auxiliary =
      ['warmup', 'recovery'].includes(f.context) || ['warmup', 'recovery'].includes(f.cardio?.phase ?? '')
    if (!auxiliary && ++group.mainCount === 1) {
      e.at = at
      e.setup = setup
      e.recorded = f.anchor === 'recorded'
    }
    if (row.verification_status !== 'verified' || f.status !== 'completed' || f.precision !== 'exact') {
      e.notes.push('Unconfirmed or incomplete observation')
      continue
    }
    const record =
      row.normalized?.kind === 'interval' && row.normalized.key === canonicalKey(f.originalKey)
        ? row.normalized
        : undefined
    const v = record?.values ?? actualValues(f.interval.metrics)
    e.notes.push(
      'Actual ' +
        f.ordinal +
        ' · ' +
        f.interval.metrics
          .filter((m) => m.value !== null)
          .map((m) => m.value + ' ' + m.unit)
          .join(' · ') +
        ' · ' +
        f.context +
        ' · revision ' +
        f.revision,
    )
    ;(e.actuals ??= []).push({ label: 'Actual ' + f.ordinal + ' · ' + f.context, metrics: f.interval.metrics })
    if (auxiliary || ['mixed', 'partial'].includes(f.cardio?.phase ?? '')) continue
    if (e.setup !== setup) group.conflict = true
    const native = record?.recording
    if (
      native &&
      'speed' in native &&
      sport === 'run' &&
      f.context === 'training' &&
      f.cardio?.phase === 'steady' &&
      f.cardio.mainLaps?.sha256 === native.sha256 &&
      native.used.length &&
      native.used.every((i) => f.cardio?.mainLaps?.indices.includes(i)) &&
      positive(native.speed)
    ) {
      e.links.push(native.source, native.sha256)
      add(
        e,
        'Aerobic',
        'Native lap near 140 bpm',
        native.speed,
        'm/s',
        'Measured watch lap aggregate · watch HR 135–145 bpm',
      )
    }
    if (native && 'windows' in native && sport === 'bike') {
      const { source, sha256, windows } = native
      e.links.push(source, sha256)
      for (const w of windows)
        add(
          e,
          'Capacity',
          w.seconds / 60 + ' min power',
          w.mean,
          'W',
          'Verified native power · ' + new Date(w.start * 1000).toISOString(),
          false,
          w.seconds,
        )
    }
    // Explicit factual qualifiers only. No inference from prescribed targets, RPE, or class titles.
    const context = [f.variant, f.evidence, f.equipment].filter(Boolean).join(' ').toLowerCase()
    const continuous =
      /\bcontinuous\b/.test(context) &&
      !/(not continuous|discontinuous|paused|partial|mixed|estimated|unverified|unreliable|interrupted)/.test(
        context,
      )
    const indoor = /\b(indoor|treadmill|peloton)\b/.test(context),
      outdoor = /\boutdoor\b/.test(context)
    const protocol = /\brace\b/.test(context) ? 'race' : /\btime[- ]trial\b/.test(context) ? 'time trial' : null
    const effort = /\bnear[- ]maximal\b/.test(context)
      ? 'near-maximal'
      : /\bmaximal\b/.test(context)
        ? 'maximal'
        : null
    const declared = [f.variant, f.evidence].some((value) =>
      /^(?:(?:outdoor|indoor) )?continuous (?:near[- ])?maximal (?:race|time[- ]trial|20[- ]min(?:ute)? ftp test)$/i.test(
        value ?? '',
      ),
    )
    if (
      declared &&
      continuous &&
      indoor !== outdoor &&
      effort &&
      !/\b(no|not|non|uncertain|unknown|planned)\b/.test(context) &&
      positive(v.seconds)
    ) {
      const ftp = sport === 'bike' && /\b20[- ]min(?:ute)? ftp test\b/.test(context)
      if (ftp || (sport === 'run' && protocol && positive(v.meters)))
        e.trial = {
          sport,
          date,
          id,
          setup,
          start: at,
          continuous,
          verified: true,
          environment: indoor ? 'indoor' : 'outdoor',
          protocol: ftp ? '20 min FTP test' : protocol!,
          effort,
          seconds: v.seconds,
          meters: v.meters ?? undefined,
          meanWatts: v.watts ?? undefined,
        }
    }
    if (f.cardio) e.trial = qualify(e, v, f.cardio)
    if (
      positive(v.seconds) &&
      (f.cardio ? f.cardio.phase === 'work' : /^(hard|work)( interval)?$/i.test(f.variant ?? ''))
    ) {
      // Relative work time for duration weighting only. No fabricated UTC or HR alignment.
      const start = group.reps.at(-1)?.end ?? 0
      group.reps.push({
        id: String(f.ordinal),
        kind: 'hard',
        verified: true,
        setup,
        format: f.cardio?.format ?? 'Work',
        ...(sport === 'row' && positive(v.meters) && { meters: v.meters }),
        mode: '',
        start,
        end: start + v.seconds,
        output: sport === 'bike' ? v.watts : v.mps,
        cadence: v.rpm ?? v.spm ?? undefined,
      })
    }
    summary(
      e,
      v,
      'Verified actual',
      f.cardio ? f.cardio.continuous === true && f.cardio.phase === 'whole' : continuous,
    )
    // An explicitly verified whole row can report its elapsed average
    // without asserting uninterrupted work or predicting race capacity.
    if (
      sport === 'row' &&
      f.cardio?.phase === 'whole' &&
      f.cardio.continuous == null &&
      positive(v.seconds) &&
      positive(v.meters)
    )
      add(
        e,
        'Capacity',
        '500 m split',
        (500 * v.seconds) / v.meters,
        's/500 m',
        'Whole row · elapsed average',
        true,
      )
    if (
      sport === 'row' &&
      f.interval.metrics.some((m) => m.metric === 'rowing_split' && positive(m.value)) &&
      !e.metrics.some((m) => m.title === '500 m split')
    )
      add(
        e,
        'Capacity',
        '500 m split',
        f.interval.metrics.find((m) => m.metric === 'rowing_split')?.value,
        's/500 m',
        'Recorded split',
        true,
      )
  }
  return [...grouped.values()].map(({ e, reps, mainCount, conflict }) => {
    if (mainCount > 1 || conflict) {
      e.metrics = []
      delete e.trial
    }
    if (conflict) e.excluded = 'Ambiguous exposure'
    else if (reps.length) {
      e.metrics = []
      intervals(e, reps, [])
    }
    return e
  })
}
// Actuals are tied to pinned occurrences, never to a FIT lap by ordinal.
// Keep each logged interval distinct even when only one of many was saved.
function loggedIntervals(s: Saved, sport: Sport) {
  const slots = s.snapshot?.occurrences?.filter((o) => o.type === 'interval' || o.type === 'warmup') ?? []
  // Count all possible main slots, including unlogged repetitions. A
  // single saved rep of a larger work block cannot become a whole trial.
  const mainCount = slots.length
    ? slots.filter((slot) => {
        if (slot.type === 'warmup') return false
        const phase =
          s.snapshot?.exercises[slot.exercise]?.intervalBlocks?.[slot.block!]?.segments[slot.segment!]?.phase
        return !phase || phase === 'work'
      }).length
    : s.entries.length
  return s.entries
    .flatMap((raw, index) => {
      const item = raw as {
        normalized?: Stored
        occurrence?: string
        revision?: number
        actual?: unknown
        entry?: string
      }
      const p = intervalActual.safeParse(item?.actual ?? raw)
      if (!p.success) return []
      const position = slots.findIndex((o) => o.id === item.occurrence)
      const slot = slots[position]
      const exercise = slot && s.snapshot?.exercises[slot.exercise]
      const segment =
        slot?.type === 'warmup'
          ? exercise?.warmups?.[slot.segment!]
          : exercise?.intervalBlocks?.[slot?.block!]?.segments[slot?.segment!]
      if (segment ? segment.modality !== sport : s.kind !== sport) return []
      if (slots.length && position < 0) return []
      const ordinal = (position < 0 ? index : position) + 1
      const label =
        'Interval ' + ordinal + (slot ? ' · ' + slot.key : '') + (segment?.phase ? ' · ' + segment.phase : '')
      return [
        {
          label,
          phase: slot?.type === 'warmup' ? 'warmup' : segment?.phase,
          ordinal,
          actual: p.data,
          values: item.normalized?.kind === 'interval' ? item.normalized.values : actualValues(p.data.metrics),
          occurrence: item.occurrence,
          entry: item.entry,
          revision: item.revision,
          mainCount,
          count: slots.length || s.entries.length,
        },
      ]
    })
    .sort((a, b) => a.ordinal - b.ordinal)
}
function projectLogged(e: Exposure, manual: ReturnType<typeof loggedIntervals>) {
  if (!manual.length) return
  if (e.source !== 'Stunna') e.source = 'Stunna actuals + ' + e.source
  const native = e.metrics
  e.metrics = []
  for (const item of manual) {
    const { actual, label, occurrence, revision, entry } = item
    const v = item.values
    ;(e.actuals ??= []).push({ label, metrics: actual.metrics })
    const basis = 'Logged actual' + (revision ? ' · revision ' + revision : '')
    e.notes.push(
      label +
        ' · ' +
        basis +
        ' · ' +
        actual.metrics
          .filter((m) => m.value !== null)
          .map((m) => m.value + ' ' + m.unit)
          .join(' · '),
    )
    const put = (name: string, value: number | null | undefined, unit: string, derived = false) => {
      if (value == null || !Number.isFinite(value)) return
      add(
        e,
        'Intervals',
        label + ' · ' + name,
        value,
        unit,
        derived ? 'Derived from ' + basis : basis,
        name === 'Pace' || name === 'Split',
      )
      const metric = e.metrics.at(-1)!
      metric.logged = { occurrence, entry, revision }
    }
    put('Distance', v.meters, 'm')
    put('Duration', v.seconds, 's')
    put('Power', v.watts, 'W')
    put('Cadence', v.rpm, 'rpm')
    put('Stroke rate', v.spm, 'spm')
    put('Speed', v.mps, 'm/s', !actual.metrics.some((m) => m.metric === 'speed' && m.value != null))
    for (const m of actual.metrics) {
      if (m.metric === 'pace') put('Pace', m.value, m.unit)
      if (m.metric === 'rowing_split') put('Split', m.value, m.unit)
    }
  }
  // A single explicitly logged interval covering the native elapsed span
  // can conflict with a native aggregate. Retain the original only in detail.
  const only = manual.length === 1 && manual[0].count === 1 ? manual[0].values : null
  const elapsed = native.find((m) => m.title === 'Elapsed time')?.value
  const sameSpan = only && positive(only.seconds) && elapsed === only.seconds
  const replaced = new Set<string>()
  if (sameSpan) {
    replaced.add('Elapsed time')
    if (only.meters != null) replaced.add('Distance')
    if (only.mps != null) replaced.add('Average speed')
    if (only.watts != null) replaced.add('Average power')
    if (only.rpm != null) replaced.add('Cadence')
    if (only.spm != null) replaced.add('Stroke rate')
    if (
      e.trial &&
      ((only.meters != null && only.meters !== e.trial.meters) ||
        (only.watts != null && e.sport === 'bike' && only.watts !== e.trial.meanWatts))
    )
      delete e.trial
  }
  for (const m of native) {
    if (
      replaced.has(m.title) ||
      (sameSpan &&
        only.meters != null &&
        e.sport === 'row' &&
        (m.title === '500 m split' || m.category === 'Benchmarks'))
    ) {
      e.notes.push(
        'Native evidence · ' + m.title + ' · ' + m.value + ' ' + m.unit + ' · logged actual takes precedence',
      )
    } else e.metrics.push(m)
  }
}
export async function readCardio(
  principal: TrainingPrincipal,
  input: unknown,
  database = getTrainingDatabase,
  now = () => new Date(),
  hydrate = fullFit,
  through?: string,
) {
  assertSourceAccess(principal, 'training.read')
  const { sport, range, detail } = cardioFields.parse(input)
  const data = await database().transaction(principal.subject, async (tx) => {
    const {
      rows: [owner],
    } = await tx.query<{ id: string; time_zone: string }>(
      'SELECT id,time_zone FROM stunna.athletes WHERE auth0_sub=$1',
      [principal.subject],
    )
    if (!owner) throw Error('No owner')
    const zone = owner.time_zone,
      local = localTrainingDate(now(), zone),
      today = through && through < local ? through : local
    const start =
      range === 'four'
        ? moveTrainingDate(today, -27)
        : range === 'block'
          ? (await strategicContext(tx, owner.id, today)).active?.strategy.startsOn
          : undefined
    if (range === 'block' && !start) throw Error('No current block')
    const args = [owner.id, today, zone]
    const facts = (
      await tx.query<Fact>(
        `SELECT id,performed_at AS at,performance,verification_status,source_reference,
 (SELECT w.result->'normalized' FROM stunna.write_requests w WHERE w.athlete_id=b.athlete_id AND w.idempotency_key=b.id) AS normalized FROM stunna.exercise_benchmarks b WHERE athlete_id=$1 AND ${currentBenchmark}
 AND performance ? 'interval' AND (performed_at AT TIME ZONE $3)::date <= $2::date ORDER BY performed_at,(performance->>'ordinal')::int,id LIMIT 2001`,
        args,
      )
    ).rows
    const storage = await sourceStorageAvailable(tx)
    const sessions = (
      await tx.query<Saved>(
        `SELECT a.id,a.notes,a.prescription_snapshot AS snapshot,correction.event->'device' AS device,correction.event->>'anchor' AS anchor,
 COALESCE(correction.event->'cardio',(SELECT w.result->'cardio' FROM stunna.write_requests w
 WHERE w.athlete_id=a.athlete_id AND w.result->>'actualSessionId'=a.id::text AND w.result ? 'completedAt' AND w.result ? 'cardio' LIMIT 1)) AS context,${reportingDay('$3')}::text AS report_day,${performed} AS at,${modality} AS kind,${historicalStatus} AS status,
 ARRAY(SELECT jsonb_build_object('actual',value,'occurrence',occurrence_id,'revision',revision,'entry',id,
 'normalized',(SELECT w.result->'normalized' FROM stunna.write_requests w WHERE w.athlete_id=a.athlete_id AND w.result->>'entryId'=actual.id::text LIMIT 1))
 FROM (SELECT DISTINCT ON(item_key) value,item_key,occurrence_id,revision,id FROM stunna.session_entries WHERE athlete_id=a.athlete_id AND session_id=a.id AND kind='interval' ORDER BY item_key,revision DESC) actual) AS entries,
 ${
   storage
     ? `ARRAY(SELECT latest.evidence FROM stunna.source_links l JOIN LATERAL
 (SELECT evidence FROM stunna.source_evidence_revisions WHERE athlete_id=l.athlete_id AND link_id=l.id ORDER BY revision DESC LIMIT 1) latest ON true
 WHERE l.athlete_id=a.athlete_id AND l.session_id=a.id AND l.provider='garmin')`
     : 'ARRAY[]::jsonb[]'
 } AS records
 FROM stunna.actual_sessions a JOIN stunna.planned_sessions p ON p.id=a.planned_session_id AND p.athlete_id=a.athlete_id ${eventJoin}
 WHERE a.athlete_id=$1 AND ${reportingDay('$3')} <= $2::date AND ${modality} IN ($4,'other')
 ORDER BY report_day DESC,${performed} DESC,a.id LIMIT 201`,
        [...args, sport],
      )
    ).rows
    const masses =
      sport === 'bike'
        ? (
            await tx.query<Mass>(
              `SELECT id,unit,value::float8 AS value,(measured_at AT TIME ZONE time_zone)::date::text AS date,extract(epoch from measured_at)::float8*1000 AS at
 FROM stunna.body_measurements m WHERE athlete_id=$1 AND kind='weight' AND ${currentMeasurement} ORDER BY measured_at DESC LIMIT 2001`,
              [owner.id],
            )
          ).rows
        : []
    if (facts.length > 2000 || sessions.length > 200 || masses.length > 2000) throw Error('Incomplete history')
    return { zone, start, today, facts, sessions, masses }
  })
  const { zone, start, today, facts, sessions, masses } = data
  for (const s of sessions) s.records = s.records.map((e) => reviewedEvidence(e, s.device))
  // Recover legacy comparison bounds from the digest-verified original BEFORE
  // resolving the pair. Otherwise an invalid legacy clock prevents its own repair.
  const target = sessions.find((s) => s.id === detail && s.status === 'completed')
  const { records, failed } = await recoverDetail(target?.records ?? [], hydrate)
  if (target) target.records = records
  const groups = resolve(sessions.flatMap((s) => s.records.map((r) => linked(s.id, r))))
  const rows = imported(facts, sport, zone)
  for (const s of sessions) {
    const pair = groups.find((g) => g.group.some((r) => r.session === s.id))
    const manual = loggedIntervals(s, sport)
    if (
      s.kind !== sport &&
      !(s.kind === 'other' && cardioContext.safeParse(s.context).data?.sport === sport) &&
      !manual.length &&
      !(s.kind === 'other' && pair?.group[0].sport === sport)
    )
      continue
    const parsed = cardioContext.safeParse(s.context)
    const ctx = parsed.success && parsed.data.sport === sport
      ? parsed.data
      : s.context == null && !manual.some((item) => !item.phase || item.phase === 'work')
        ? automaticContext(s.records, sport, s.notes ?? '')
        : undefined
    const machine = s.records.some((r) => r.recording?.origin === 'peloton_import')
    const e: Exposure = {
      sport,
      id: s.id,
      date: s.report_day,
      at: new Date(s.at).getTime(),
      setup: setting(sport, '', ctx, machine),
      recorded: s.anchor === 'recorded' || (s.anchor !== 'chicago-noon' && !!s.snapshot),
      links: [s.id, ...s.records.flatMap((r) => ['garmin:' + r.sourceId, r.contentSha256])],
      source:
        s.records
          .map((r) => (r.recording?.origin === 'peloton_import' ? 'Peloton' : 'Garmin') + ' ' + r.sourceId)
          .join(' + ') || 'Stunna',
      notes: [],
      metrics: [],
    }
    rows.push(e)
    if (s.status !== 'completed') {
      e.excluded = 'Incomplete'
      e.notes.push('Incomplete · excluded')
      continue
    }
    if (ctx?.phase && ['warmup', 'recovery', 'partial', 'mixed'].includes(ctx.phase)) e.excluded = ctx.phase
    for (const r of s.records) {
      if (failed.has(r.sourceId)) e.notes.push(failed.get(r.sourceId)!)
      if (!detail && (needsDetail(r) || (pair?.reason && !r.recordBounds))) e.hydrate = true
    }
    const planned = intent(s.snapshot)
    const apply = () => {
      projectLogged(e, manual)
      if (e.excluded) {
        delete e.trial
        return
      }
      const main = manual.filter((item) => !item.phase || item.phase === 'work')
      const single = main.length === 1 && main[0].mainCount === 1 ? main[0] : undefined
      if (single) {
        const split = single.actual.metrics.find((m) => m.metric === 'rowing_split')?.value
        if (
          sport === 'row' &&
          positive(split) &&
          (!ctx?.phase || ctx.phase === 'whole') &&
          !e.metrics.some((m) => m.title === '500 m split')
        )
          add(e, 'Capacity', '500 m split', split, 's/500 m', 'Recorded split', true)
        if (!ctx) return
        const v = single.values
        const nativeElapsed = e.metrics.find((m) => m.title === 'Elapsed time')?.value
        if (
          (!e.trial || single.count > 1) &&
          (!pair ||
            (!pair.reason &&
              !e.notes.some((n) => n.startsWith('Timer pause')) &&
              (single.count > 1 || nativeElapsed == null || nativeElapsed === v.seconds)))
        )
          e.trial = qualify(e, v, ctx, planned)
        if (
          sport === 'row' &&
          ctx.phase === 'whole' &&
          ctx.continuous &&
          positive(v.meters) &&
          positive(v.seconds) &&
          !e.metrics.some((m) => m.title === '500 m split')
        )
          add(
            e,
            'Capacity',
            '500 m split',
            (500 * v.seconds) / v.meters,
            's/500 m',
            'Logged continuous actual',
            true,
          )
      }
      if (sport === 'row' && ctx?.phase === 'work' && manual.length) {
        const reps: Rep[] = []
        for (const item of manual) {
          if (item.phase && item.phase !== 'work') continue
          const v = item.values
          if (!positive(v.seconds) || !positive(v.mps)) continue
          const start = reps.at(-1)?.end ?? 0
          reps.push({
            id: String(item.ordinal),
            kind: 'hard',
            setup: e.setup,
            format: ctx.format ?? 'Work',
            meters: v.meters ?? undefined,
            verified: true,
            start,
            end: start + v.seconds,
            mode: '',
            output: v.mps,
          })
        }
        if (reps.length) {
          e.metrics = e.metrics.filter((m) => !m.title.startsWith('Work interval split'))
          intervals(e, reps, [])
        }
      }
    }
    if (!pair || pair.reason || pair.group.some((r) => r.sport !== sport)) {
      apply()
      e.notes.push(pair?.reason ?? 'No verified matching recording')
      continue
    }
    fitMetrics(e, s.records, masses, s.notes ?? '', ctx, planned)
    if (planned && componentOnly(s.snapshot, e.trial?.meters)) {
      delete e.trial
      e.notes.push('Recording too short to confirm primary benchmark')
    }
    apply()
    if (e.setup === 'Unverified setting') e.notes.push('Unknown or conflicting setup')
    if (planned && !e.trial)
      e.notes.push('Test intent only · confirmed effort and continuous measured result required')
  }
  if (detail && !rows.some((r) => r.id === detail)) throw Error('Unknown session')
  const resolved = reconcile(rows)
  return { version, start, today, ...report(resolved, sport, start, today), rows: resolved }
}
