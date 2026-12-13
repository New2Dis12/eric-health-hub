import 'server-only'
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
} from '../effective-history'
import { localTrainingDate, moveTrainingDate } from '../context-models'
import { strategicContext } from '../strategy'
import { observation } from '../observation'
import { intervalActual } from '../logging-models'
import type { TrainingPrincipal } from '../auth'
import type { SourceEvidence } from '../source-evidence-models'
import { actualValues, positive, type Sport, type Mass, version } from './capacity'
import { fullFit, linked, resolve } from './coverage'
import { fitMetrics, summary, intervals, type Exposure } from './report'
import { report } from './aggregate'
import type { Rep } from './windows'

type Fact = { id: string; at: Date; performance: unknown; verification_status: string }
type Saved = {
  notes: string
  id: string
  at: Date
  kind: string
  status: string
  records: SourceEvidence[]
  entries: unknown[]
}
export const cardioFields = z.strictObject({
  sport: z.enum(['run', 'bike', 'row']),
  range: z.enum(['four', 'all', 'block']),
  detail: z.uuid().optional(),
})
const sportOf = (key: string): Sport | undefined => {
  const keys = key.toLowerCase().split(/[-_ ]/)
  if (
    keys.some((k) => ['barbell', 'dumbbell', 'landmine', 'carry', 'ski', 'swim', 'mixed', 'triathlon'].includes(k))
  )
    return
  if (keys.some((k) => ['bike', 'ride', 'cycling'].includes(k))) return 'bike'
  if (keys.some((k) => ['row', 'rowing', 'rower'].includes(k))) return 'row'
  if (keys.some((k) => ['running', 'run', 'treadmill', '5k', '10k'].includes(k))) return 'run'
}
export function imported(rows: Fact[], sport: Sport, zone: string) {
  const grouped = new Map<string, { e: Exposure; reps: Rep[]; ordinals: Set<number>; conflict: boolean }>()
  for (const row of rows) {
    const parsed = observation.safeParse(row.performance)
    if (!parsed.success) continue
    const f = parsed.data
    if (sportOf(f.originalKey) !== sport || !f.interval) continue
    const date = localTrainingDate(new Date(row.at), zone),
      at = new Date(row.at).getTime()
    const id = 'actual:' + f.exposure
    const setup = [f.equipment, f.variant].filter(Boolean).join(' · ') || f.originalKey
    if (!grouped.has(id))
      grouped.set(id, {
        e: { id, date, at, sport, setup, source: 'Historical actual', notes: [], metrics: [] },
        reps: [],
        ordinals: new Set(),
        conflict: false,
      })
    const group = grouped.get(id)!,
      e = group.e
    if (group.ordinals.has(f.ordinal) || date !== e.date) group.conflict = true
    group.ordinals.add(f.ordinal)
    if (row.verification_status !== 'verified' || f.status !== 'completed' || f.precision !== 'exact') {
      e.notes.push('Unconfirmed or incomplete observation')
      continue
    }
    const v = actualValues(f.interval.metrics)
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
    if (['warmup', 'recovery'].includes(f.context)) continue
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
    if (positive(v.seconds) && /^(hard|work)( interval)?$/i.test(f.variant ?? '')) {
      // Relative work time for duration weighting only. No fabricated UTC or HR alignment.
      const start = group.reps.at(-1)?.end ?? 0
      group.reps.push({
        id: String(f.ordinal),
        kind: 'hard',
        verified: true,
        setup,
        format: f.originalKey,
        mode: '',
        start,
        end: start + v.seconds,
        output: sport === 'bike' ? v.watts : v.mps,
        cadence: v.rpm ?? v.spm ?? undefined,
      })
    }
    summary(e, v, 'Verified actual', continuous)
  }
  return [...grouped.values()].map(({ e, reps, ordinals, conflict }) => {
    if (ordinals.size > 1 || conflict) {
      e.metrics = []
      delete e.trial
    }
    if (conflict) e.notes.push('Ambiguous exposure · excluded')
    else if (reps.length) {
      e.metrics = []
      intervals(e, reps, [])
    }
    return e
  })
}
export async function readCardio(
  principal: TrainingPrincipal,
  input: unknown,
  database = getTrainingDatabase,
  now = () => new Date(),
  hydrate = fullFit,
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
      today = localTrainingDate(now(), zone)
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
        `SELECT id,performed_at AS at,performance,verification_status FROM stunna.exercise_benchmarks b WHERE athlete_id=$1 AND ${currentBenchmark}
 AND performance ? 'interval' AND (performed_at AT TIME ZONE $3)::date <= $2::date ORDER BY performed_at,(performance->>'ordinal')::int,id LIMIT 2001`,
        args,
      )
    ).rows
    const storage = await sourceStorageAvailable(tx)
    const sessions = (
      await tx.query<Saved>(
        `SELECT a.id,a.notes,${performed} AS at,${modality} AS kind,${historicalStatus} AS status,
 ARRAY(SELECT value FROM (SELECT DISTINCT ON(item_key) value,item_key FROM stunna.session_entries WHERE athlete_id=a.athlete_id AND session_id=a.id AND kind='interval' ORDER BY item_key,revision DESC) actual) AS entries,
 ${
   storage
     ? `ARRAY(SELECT latest.evidence FROM stunna.source_links l JOIN LATERAL
 (SELECT evidence FROM stunna.source_evidence_revisions WHERE athlete_id=l.athlete_id AND link_id=l.id ORDER BY revision DESC LIMIT 1) latest ON true
 WHERE l.athlete_id=a.athlete_id AND l.session_id=a.id AND l.provider='garmin')`
     : 'ARRAY[]::jsonb[]'
 } AS records
 FROM stunna.actual_sessions a JOIN stunna.planned_sessions p ON p.id=a.planned_session_id AND p.athlete_id=a.athlete_id ${eventJoin}
 WHERE a.athlete_id=$1 AND (${performed} AT TIME ZONE $3)::date <= $2::date AND ${modality} IN ($4,'other')
 ORDER BY ${performed} DESC,a.id LIMIT 201`,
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
  const groups = resolve(sessions.flatMap((s) => s.records.map((r) => linked(s.id, r))))
  const rows = detail ? [] : imported(facts, sport, zone)
  for (const s of sessions) {
    const pair = groups.find((g) => g.group.some((r) => r.session === s.id))
    if (s.kind !== sport && !(s.kind === 'other' && pair?.group[0].sport === sport)) continue
    if (detail && detail !== s.id) continue
    const machine = s.records.some((r) => r.recording?.origin === 'peloton_import')
    const e: Exposure = {
      sport,
      id: s.id,
      date: localTrainingDate(new Date(s.at), zone),
      at: new Date(s.at).getTime(),
      setup: machine ? 'Peloton' : 'Garmin · setting unverified',
      source:
        s.records
          .map((r) => (r.recording?.origin === 'peloton_import' ? 'Peloton' : 'Garmin') + ' ' + r.sourceId)
          .join(' + ') || 'Stunna',
      notes: [],
      metrics: [],
    }
    rows.push(e)
    if (s.status !== 'completed') {
      e.notes.push('Incomplete · excluded')
      continue
    }
    const manual = s.entries.flatMap((x) => {
      const p = intervalActual.safeParse(x)
      return p.success ? [p.data] : []
    })
    for (const a of manual)
      e.notes.push(
        'Logged interval · ' +
          a.metrics
            .filter((m) => m.value !== null)
            .map((m) => m.value + ' ' + m.unit)
            .join(' · '),
      )
    if (!pair || pair.reason || pair.group.some((r) => r.sport !== sport)) {
      e.notes.push(pair?.reason ?? 'No verified matching recording')
      continue
    }
    const native = []
    for (const r of s.records) {
      const needs =
        r.coverage.samplesTruncated || r.coverage.lapsTruncated || r.coverage.sampleIntervalSeconds !== 1
      if (needs && detail === s.id) {
        const result = await hydrate(r)
        if (result.evidence) {
          native.push(result.evidence)
          continue
        }
        e.notes.push(result.reason ?? 'Incomplete FIT')
      } else if (needs) e.hydrate = true
      native.push(r)
    }
    fitMetrics(e, native, masses, s.notes ?? '')
  }
  if (detail && !rows.some((r) => r.id === detail)) throw Error('Unknown session')
  return { version, start, today, ...report(rows, sport, start, today), rows }
}
