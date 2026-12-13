import 'server-only'
import { z } from 'zod'
import type { TrainingPrincipal } from '../auth'
import { assertSourceAccess, readSourceResult } from '../source-evidence'
import { getTrainingDatabase } from '../database'
import { currentBenchmark, eventJoin, historicalStatus, modality, performed } from '../effective-history'
import { observation } from '../observation'
import { intervalActual } from '../logging-models'
import { localTrainingDate } from '../context-models'
import { standaloneCardio } from '../standalone-cardio'
import type { SessionSnapshot } from '../session'
import { garminDateRange } from '../../garmin'
import { actualValues, version } from './capacity'
import { discover, linked, resolve, fullFit } from './coverage'
import { series, best } from './windows'
import type { SourceEvidence } from '../source-evidence-models'

type Session = {
  id: string
  at: Date
  kind: string
  status: string
  snapshot: SessionSnapshot | null
  corrected: boolean
}
type Fact = { id: string; at: Date; exercise_key: string; performance: unknown; verification_status: string }
type Entry = { session_id: string; id: string; revision: number; occurrence_id: string; value: unknown }
export const inventoryFields = z.strictObject({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  detailSession: z.uuid().optional(),
})

function auditSource(e: SourceEvidence) {
  return {
    sourceId: e.sourceId,
    origin: e.recording?.origin,
    modality: e.modality,
    start: e.startUtc,
    end: e.endUtc,
    records: e.coverage.records,
    samples: e.sensors.samples.length,
    interval: e.coverage.sampleIntervalSeconds,
    nativeLaps: e.coverage.nativeLaps,
    laps: e.laps.length,
    samplesTruncated: e.coverage.samplesTruncated,
    lapsTruncated: e.coverage.lapsTruncated,
    fields: e.sensors.columns.map((field, i) => ({
      field,
      unit: e.sensors.units[i],
      present: e.sensors.samples.filter((s) => typeof s[i] === 'number' && Number.isFinite(s[i])).length,
    })),
    summary: e.summary.filter((m) => m.value != null),
  }
}
export function demonstrated(e: SourceEvidence) {
  if (e.coverage.samplesTruncated || e.coverage.sampleIntervalSeconds !== 1) return []
  const elapsed = e.summary.find((x) => x.field === 'elapsedSeconds')?.value
  const timer = e.summary.find((x) => x.field === 'timerSeconds')?.value
  // Without timer event boundaries we cannot safely locate a recorded pause.
  if (elapsed != null && timer != null && Math.abs(elapsed - timer) > 0.001) return []
  const bike = e.modality === 'bike'
  if (!bike && e.modality !== 'run') return []
  const speed = series(e, bike ? 'powerWatts' : 'speedMetersPerSecond')
  const distance = bike ? [] : series(e, 'distanceMeters')
  return (bike ? [5, 60, 300, 1200] : [60, 300, 600, 1200]).flatMap((seconds) => {
    const measured = best(speed, seconds)
    const winner = measured ?? best(distance, seconds)
    if (!winner || (!bike && winner.mean <= 0)) return []
    return [
      {
        source: e.sourceId,
        seconds,
        ...winner,
        unit: bike ? 'W' : 'm/s',
        basis: bike ? 'power' : measured ? 'speed' : 'distance delta',
        ...(!bike && { meters: winner.mean * seconds, paceSecondsPerKm: 1000 / winner.mean }),
      },
    ]
  })
}

// Private inventory only. Resolve effective history under RLS before fetching
// anything externally. Narrow periods on overflow instead of silently paging
// partial exposure groups. Only one owned session can request native detail.
export async function inventory(
  principal: TrainingPrincipal,
  input: unknown,
  database = getTrainingDatabase,
  provider = { discover, fullFit },
) {
  assertSourceAccess(principal, 'training.read')
  const { startDate, endDate, detailSession } = inventoryFields.parse(input)
  garminDateRange.parse({ startDate, endDate })
  const snapshot = await database().transaction(principal.subject, async (tx) => {
    const {
      rows: [owner],
    } = await tx.query<{ id: string; time_zone: string }>(
      'SELECT id,time_zone FROM stunna.athletes WHERE auth0_sub=$1',
      [principal.subject],
    )
    if (!owner) return null
    const args = [owner.id, startDate, endDate, owner.time_zone]
    const sessions = (
      await tx.query<Session>(
        `SELECT a.id,${performed} AS at,${modality} AS kind,${historicalStatus} AS status,
 a.prescription_snapshot AS snapshot,correction.event IS NOT NULL AS corrected
 FROM stunna.actual_sessions a JOIN stunna.planned_sessions p ON p.athlete_id=a.athlete_id AND p.id=a.planned_session_id ${eventJoin}
 WHERE a.athlete_id=$1 AND (${performed} AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date
 ORDER BY ${performed},a.id LIMIT 65`,
        args,
      )
    ).rows
    const facts = (
      await tx.query<Fact>(
        `SELECT id,performed_at AS at,exercise_key,performance,verification_status
 FROM stunna.exercise_benchmarks b WHERE athlete_id=$1 AND ${currentBenchmark}
 AND (performed_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date AND performance ? 'interval'
 ORDER BY performed_at,id LIMIT 501`,
        args,
      )
    ).rows
    const entries = (
      await tx.query<Entry>(
        `SELECT DISTINCT ON(session_id,item_key) session_id,id,revision,occurrence_id,value
 FROM stunna.session_entries WHERE athlete_id=$1 AND session_id=ANY($2::uuid[]) AND kind='interval'
 ORDER BY session_id,item_key,revision DESC LIMIT 501`,
        [owner.id, sessions.map((s) => s.id)],
      )
    ).rows
    if (sessions.length > 64 || facts.length > 500 || entries.length > 500)
      throw Error('Narrow the coverage period')
    const workouts = []
    for (const s of sessions) {
      const { evidence } = await readSourceResult(tx, owner.id, s.id)
      const intervals = entries
        .filter((x) => x.session_id === s.id)
        .map(({ id, revision, occurrence_id, value }) => {
          const parsed = intervalActual.safeParse(value)
          return {
            id,
            revision,
            occurrence_id,
            actual: parsed.success ? parsed.data : null,
            values: parsed.success && s.status === 'completed' ? actualValues(parsed.data.metrics) : null,
          }
        })
      const sport = s.corrected ? s.kind : (standaloneCardio(s.snapshot) ?? s.kind)
      if (evidence.length || intervals.length || ['run', 'bike', 'row'].includes(sport))
        workouts.push({
          id: s.id,
          date: localTrainingDate(new Date(s.at), owner.time_zone),
          sport,
          status: s.status,
          evidence,
          intervals,
        })
    }
    const imported = facts.map((f) => {
      const parsed = observation.safeParse(f.performance)
      const fact = parsed.success ? parsed.data : null
      const usable =
        f.verification_status === 'verified' && fact?.status === 'completed' && fact.precision === 'exact'
      return {
        id: f.id,
        date: localTrainingDate(new Date(f.at), owner.time_zone),
        key: f.exercise_key,
        fact,
        values: usable && fact.interval ? actualValues(fact.interval.metrics) : null,
      }
    })
    return { workouts, imported }
  })
  if (!snapshot || (detailSession && !snapshot.workouts.some((s) => s.id === detailSession)))
    throw Error('Coverage unavailable')
  const listing = await provider.discover(startDate, endDate)
  const groups = resolve([
    ...snapshot.workouts.flatMap((s) => s.evidence.map((r) => linked(s.id, r.evidence))),
    ...listing.rows,
  ])
  const workouts = []
  for (const { evidence, ...workout } of snapshot.workouts) {
    const match = groups.find((g) => g.group.some((r) => r.session === workout.id))
    const reason =
      workout.status !== 'completed'
        ? 'not completed'
        : !match
          ? 'no confirmed recording'
          : (match.reason ?? (match.group.some((r) => r.sport !== workout.sport) ? 'sport mismatch' : null))
    const sources = []
    for (const { id, revision, evidence: e } of evidence) {
      const hydrate =
        !reason &&
        workout.id === detailSession &&
        (e.coverage.samplesTruncated || e.coverage.lapsTruncated || e.coverage.sampleIntervalSeconds !== 1)
      const result = hydrate ? await provider.fullFit(e) : null
      const native = result?.evidence ?? e
      const machine = evidence.some((x) => x.evidence.recording?.origin === 'peloton_import')
      const primary = !machine || e.recording?.origin === 'peloton_import'
      sources.push({
        id,
        revision,
        ...auditSource(native),
        detailIssue: result?.reason ?? null,
        windows: !reason && primary && workout.id === detailSession && !result?.reason ? demonstrated(native) : [],
      })
    }
    workouts.push({ ...workout, reason, sources, candidates: match?.candidates })
  }
  return {
    version,
    startDate,
    endDate,
    providerIssue: listing.reason,
    workouts,
    imported: snapshot.imported,
    unlinked: groups.filter((g) => !g.group[0].session),
    limitation:
      'Inventory only. Unlinked or conflicting sources require reconciliation. Samples alone do not identify effort, setup, active boundaries or test protocol.',
  }
}
