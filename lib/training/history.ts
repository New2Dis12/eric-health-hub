import { recoveryReceipt, type RecoveryReceipt } from './effective-history'
import {measurementPoint} from './canonical'
import {eventJoin,reportingDay,performed,modality,measurementReview,normalizedMeasurement,reviewedSets} from './effective-history'
import 'server-only'
import {matchingKeys, canonicalKey} from './identity'
import {currentMeasurement,currentBenchmark,historicalStatus} from './effective-history'
import { z } from 'zod'
import { ApiError } from '../private-api'
import { assertTrainingAccess, type TrainingPrincipal } from './auth'
import { contextDate, exerciseKey, localTrainingDate } from './context-models'
import { getTrainingDatabase, type TrainingDatabase, type Queryable } from './database'

// Historical lookup shares the existing owner-scoped transaction and RLS boundary.
// It does not turn retrospective observations into pinned live workout sessions.
export const historyFields = z.strictObject({
  fromDate: contextDate.optional(),
  toDate: contextDate.optional(),
  exerciseKey: exerciseKey.optional(),
  exactKey: z.boolean().optional(),
  query: z.string().trim().min(1).max(80).optional(),
  category: z.enum(['all', 'workouts', 'benchmarks', 'measurements', 'blocks']).default('all'),
  limit: z.number().int().min(1).max(50).default(25),
  offset: z.number().int().min(0).max(10000).default(0),
})
export const historyInput = historyFields.refine(
  v => !v.fromDate || !v.toDate || v.fromDate <= v.toDate,
  { message: 'fromDate must be on or before toDate' },
).refine(v => !v.exerciseKey || (!v.query && ['all','workouts','benchmarks'].includes(v.category)),
  'Use exerciseKey with workouts or benchmarks and without a text query')

export type TrainingHistoryItem = {
  id: string
  category: 'interval' | 'strength_set' | 'workout' | 'benchmark' | 'measurement' | 'block'
  date: string
  timestamp: string | null
  timePrecision: 'recorded' | 'standardized_noon' | 'stored'
  label: string
  source: string
  sourceReference: string | null
  details: Record<string, unknown>
}
type Athlete = { id: string; time_zone: string }
type BenchmarkRow = {
  id: string; exercise_key: string; performed_at: Date | string
  performance: unknown; source: string; verification_status: string
  comparison_context: string; source_reference: string | null
}
type WorkoutRow = {
  recovery?:RecoveryReceipt
  report_day:string; original_at:Date; original_kind:string; event?:Record<string,unknown>
  id: string; started_at: Date | string; completed_at: Date | string | null
  status: string; notes: string | null; rpe: number | null; source: string
  kind: string; purpose: string; plan_source: string; plan_id: string; pinned: boolean
}
type MeasurementRow = {
  review?:{source:string;anchor:string}
  id: string; kind: string; value: number; unit: string
  measured_at: Date | string; time_zone: string; source: string; revision: number
}
type BlockRow = {
  id: string; title: string; goal: string; starts_on: string; ends_on: string
  source: string; context: unknown; methodology_revision: number | null
}
const instant = (value: Date | string) => new Date(value).toISOString()
function itemDate(value: Date | string, timeZone: string) {
  return localTrainingDate(new Date(value), timeZone)
}

const chicagoClock = new Intl.DateTimeFormat('en-GB', {
  timeZone:'America/Chicago',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
})

// Import decisions come from the retrospective link and its written evidence.
// A live session on a reviewed plan, or a clock that happens to read noon, is insufficient.
function workoutProvenance(row: WorkoutRow) {
  const notes = row.notes ?? ''
  const retrospectivePlan = /\bretrospective\b/i.test(row.purpose)
  const importNote = /\b(?:historical import|imported from|standardized (?:Chicago )?noon)\b/i.test(notes)
  const retrospective = !row.pinned && (row.plan_source === 'reviewed_import'
    ? retrospectivePlan || importNote : retrospectivePlan && importNote)
  if (!retrospective) return {source: row.source, sourceReference: null, timePrecision: 'recorded' as const}
  // Sentence-ending periods delimit fields; a period inside a source ID does not.
  const splitFields = (text:string) => text.split(/[;|\n]|\.(?=\s|$)/).map(part=>part.trim())
  const header = /^HISTORICAL IMPORT \(([^,();|\r\n]+), (\d{4}-\d{2}-\d{2}) source snapshot, row ([1-9]\d*)\);\s*/i.exec(notes)
  const legacy = header && header[1].trim() && contextDate.safeParse(header[2]).success ? header : null
  if (!legacy && /^HISTORICAL IMPORT\s*\(/i.test(notes))
    return {source:'reviewed_import',sourceReference:null,timePrecision:'stored' as const}
  const clauses = splitFields(legacy ? notes.slice(legacy[0].length) : notes)
  const references:string[] = legacy ? [legacy[1]+', '+legacy[2]+' source snapshot, row '+legacy[3]] : []
  const legacyTiming = /^(?:12:00 noon America\/Chicago standardized|observed workout start)$/i
  const declared = legacy && legacyTiming.test(clauses[0])
  if (legacy) {
    // Normalize explicit metadata only. Words like "clock" in the workout
    // narrative describe the workout and do not qualify its start timestamp.
    for (const [index,field] of clauses.entries()) {
      if (/^observed workout start$/i.test(field)) clauses[index]='start recorded'
      else if (/^12:00 noon America\/Chicago standardized$/i.test(field)) clauses[index]='standardized noon'
    }
  }
  for (const field of [...clauses,...splitFields(row.purpose)]) {
    const explicit = /^(?:source reference|source row|source ref|sourceReference)\s*[:=]\s*(.*)$/i.exec(field)
    const citedRow = /^source:\s*(.+?\brow\s+#?[a-z0-9_.-]+)$/i.exec(field)
    if (explicit || citedRow) references.push((explicit ?? citedRow)![1].trim())
  }
  const unique = [...new Set(references)]
  const sourceReference = unique.length===1 && unique[0] && !/^(?:unknown|none|unspecified|unverified|n\/a)\b/i.test(unique[0])
    ? unique[0] : null
  // Match a complete affirmative declaration. Qualifications or unfamiliar
  // wording are retained in the notes and do not establish observed precision.
  const timeStatements = legacy ? clauses.filter(field=>
    /\b(?:noon|observed workout start|actual start|source start|start time|standardized|convention|date anchor|recorded start|recorded time|start recorded|time precision|timestamp|unknown start|source time|start unknown|clock time (?:unknown|not recorded))\b/i.test(field) ||
    /^(?:the\s+)?(?:(?:actual|observed|recorded|source|workout)\s+)*(?:clock(?: time)?|start(?: time)?|time)\s*(?:[:=]|\b(?:is|was|unknown|unconfirmed|uncertain|not|unavailable|missing|disputed)\b)/i.test(field) ||
    /^(?:(?:it|this|that) (?:is |was )?)?(?:unconfirmed|not confirmed|not used|not applied)$/i.test(field)) : clauses.filter(part=>
    !/^source(?: reference| ref| row|Reference)?\s*[:=]/i.test(part) &&
    (/\b(?:noon|convention|anchor|clock|time|timestamp|actual start|source start|start recorded)\b/i.test(part) ||
     /^(?:(?:it|this|that) (?:is |was )?)?(?:unconfirmed|not (?:confirmed|used|applied))$/i.test(part)))
  const affirmativeNoon = /^(?:(?:start time|time precision|timestamp)\s*(?:[:=]\s*|(?:was )?))?(?:standardized (?:to )?(?:Chicago )?noon(?: (?:Chicago|America\/Chicago))?|noon (?:Chicago )?(?:anchor|convention))$/i
  // An unknown observed start is compatible with a documented date anchor.
  // Every other timing statement must agree; a qualified or unfamiliar claim
  // can never be discarded just because another sentence looks affirmative.
  const absentStart = /^(?:(?:actual |source )?(?:start(?: time)?|clock time)(?: (?:is|was))? (?:unknown|not recorded)|unknown (?:actual |source )?(?:start(?: time)?|clock time))$/i
  const anchorStatements = timeStatements.filter(part=>!absentStart.test(part))
  const stored = new Date(row.started_at)
  const clock = chicagoClock.format(stored)
  let timePrecision: TrainingHistoryItem['timePrecision'] = 'stored'
  if (anchorStatements.length && anchorStatements.every(part=>affirmativeNoon.test(part)) &&
      clock==='12:00:00' && stored.getUTCMilliseconds()===0) {
    timePrecision='standardized_noon'
  } else if (timeStatements.length && timeStatements.every(part=>{
    const match=/^(?:(?:actual |source )?start(?: time)? (?:was )?recorded|recorded (?:(?:start|source) )?time)(?:\s*[:=]\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/i.exec(part)
    if (!match) return false
    const [,hours,minutes,seconds]=match
    return !hours || (clock.startsWith(hours.padStart(2,'0')+':'+minutes+':') && (!seconds || clock.endsWith(':'+seconds)))
  })) {
    timePrecision='recorded'
  }
  if (legacy && clauses.some(field=>/^HISTORICAL IMPORT\s*\(/i.test(field)))
    return {source:'reviewed_import',sourceReference:null,timePrecision:'stored' as const}
  if (legacy && (!declared || !sourceReference)) timePrecision='stored'
  return {source:'reviewed_import', sourceReference, timePrecision}
}

// Page the union in PostgreSQL. The stable session/occurrence/ordinal order is
// independent of correction IDs. Only logged values supply reps, load and effort.
async function readExerciseHistory(tx: Queryable, athlete: Athlete, filters: z.infer<typeof historyFields>, key: string, includeIntervals:boolean) {
  const { rows } = await tx.query<TrainingHistoryItem & { observed: Date; report_day: string }>(`
    WITH current_sets AS (
      SELECT DISTINCT ON (e.session_id,e.item_key) e.*
      FROM stunna.session_entries e WHERE e.athlete_id=$1 AND
      (e.kind='strength_set' OR ($9 AND e.kind='interval'))
      ORDER BY e.session_id,e.item_key,e.revision DESC
    ), patches AS (${reviewedSets}), effective AS (
      SELECT coalesce(r.id,e.id) AS id, coalesce(e.kind,'strength_set') AS kind,
        coalesce(e.session_id,r.session_id) AS session_id,
        coalesce(e.occurrence_id,(r.patch->>'occurrenceId')::uuid) AS occurrence_id,
        coalesce(e.set_ordinal,(r.patch->>'ordinal')::int) AS set_ordinal,
        coalesce(e.revision,0) AS revision, coalesce(r.patch->'actual',e.value) AS value,
        e.value AS original, e.id AS entry_id, r.patch,coalesce(e.source,'api') AS source,e.recorded_at
      FROM current_sets e FULL JOIN (SELECT * FROM patches WHERE patch ? 'actual') r
        ON e.session_id=r.session_id AND e.occurrence_id=(r.patch->>'occurrenceId')::uuid
        AND e.set_ordinal=(r.patch->>'ordinal')::int AND e.kind='strength_set'
    ), matched AS (
      SELECT e.*, ${reportingDay('$5', 'plan')}::text AS report_day, ${performed} AS started_at,a.started_at AS original_at,correction.event,
        coalesce(plan.planned_on,(plan.scheduled_at AT TIME ZONE plan.time_zone)::date)::text AS plan_day,
        ${historicalStatus} AS status,a.planned_session_id,a.prescription_snapshot->>'purpose' AS purpose,
        exercise.value AS movement
      FROM stunna.actual_sessions a ${eventJoin}
      JOIN stunna.planned_sessions plan ON plan.athlete_id=a.athlete_id AND plan.id=a.planned_session_id
      CROSS JOIN LATERAL jsonb_array_elements(a.prescription_snapshot->'occurrences') o
      CROSS JOIN LATERAL (SELECT a.prescription_snapshot->'exercises'->((o->>'exercise')::int) AS value) exercise
      JOIN effective e ON e.session_id=a.id AND e.occurrence_id::text=o->>'id'
      WHERE a.athlete_id=$1 AND exercise.value->>'key'=ANY($10::text[])
        AND ((o->>'type'='exercise' AND e.kind='strength_set') OR (o->>'type'='interval' AND e.kind='interval'))
        AND $8 <> 'benchmarks'
        AND ($3::date IS NULL OR ${reportingDay('$5', 'plan')} >= $3)
        AND ($4::date IS NULL OR ${reportingDay('$5', 'plan')} <= $4)
    ), evidence AS (
      SELECT id, started_at AS observed, report_day, kind AS category, movement->>'name' AS label,
        source, patch->>'source' AS "sourceReference", CASE WHEN event->>'anchor'='chicago-noon' THEN 'standardized_noon' ELSE 'recorded' END AS "timePrecision",
        session_id AS grouping, occurrence_id AS occurrence, set_ordinal AS ordinal,
        jsonb_build_object('sessionId',session_id,'sessionStatus',status,'occurrenceId',occurrence_id,
          'exerciseKey',movement->>'key','canonicalKey',$2::text,'setOrdinal',set_ordinal,'actual',value,'revision',revision,
          'recordedAt',recorded_at,'plannedDate',plan_day,'originalStartedAt',original_at,'eventCorrection',event,'setCorrection',patch,'normalized',CASE WHEN patch IS NOT NULL THEN patch->'normalized' ELSE
          (SELECT w.result->'normalized' FROM stunna.write_requests w WHERE w.athlete_id=$1 AND w.result->>'entryId'=matched.entry_id::text LIMIT 1) END,'originalEntryId',entry_id,'originalActual',original,'comparisonContext',movement->>'comparisonContext',
          'equipment',movement->>'equipment','variant',movement->>'variant','performanceContext',movement->>'performanceContext','purpose',purpose,'plannedSessionId',planned_session_id) AS details
      FROM matched
      UNION ALL
      SELECT id, performed_at, (performed_at AT TIME ZONE $5)::date::text, 'benchmark', exercise_key, source, source_reference,
        CASE WHEN performance->>'anchor'='recorded' THEN 'recorded' WHEN source='reviewed_import' AND strpos(source_reference,':noon')>0 THEN 'standardized_noon' ELSE 'stored' END,
        id,NULL::uuid,0,jsonb_build_object('canonicalKey',$2::text,'performance',performance,'verificationStatus',verification_status,
          'normalized',(SELECT w.result->'normalized' FROM stunna.write_requests w WHERE w.athlete_id=$1 AND w.idempotency_key=b.id),
          'comparisonContext',comparison_context)
      FROM stunna.exercise_benchmarks b WHERE athlete_id=$1 AND exercise_key=ANY($10::text[]) AND ${currentBenchmark}
        AND ($3::date IS NULL OR (performed_at AT TIME ZONE $5)::date >= $3)
        AND ($4::date IS NULL OR (performed_at AT TIME ZONE $5)::date <= $4)
    )
    SELECT id,observed,report_day,category,label,source,"sourceReference","timePrecision",details FROM evidence
    ORDER BY report_day DESC,observed DESC,category,grouping,occurrence,ordinal,id LIMIT $6 OFFSET $7`,
    [athlete.id,canonicalKey(key),filters.fromDate ?? null,filters.toDate ?? null,athlete.time_zone,filters.limit+1,filters.offset,filters.category,includeIntervals,filters.exactKey?[key]:matchingKeys(key)])
  return { records: rows.slice(0,filters.limit).map(({observed,report_day,...row}) => ({
    ...row, date:report_day, timestamp:instant(observed),
  })), hasMore:rows.length > filters.limit, limit:filters.limit, offset:filters.offset, timeZone:athlete.time_zone,
    limitation:'Confirmed aliases cover saved strength sets (exactKey restricts to originals) and keyed benchmarks. Narrative-only sessions have no structured set identity.' }
}

export function createTrainingHistoryReader(database: () => TrainingDatabase = getTrainingDatabase, {includeIntervals=false}={}) {
  return async (principal: TrainingPrincipal, input: unknown) => {
    if (process.env.STUNNA_ENABLED !== 'true') throw new ApiError(404, 'Not found')
    assertTrainingAccess(principal, 'training.read')
    const parsed = historyInput.safeParse(input)
    if (!parsed.success) throw new ApiError(400, 'Invalid training history filters')
    const filters = parsed.data
    // Each source is bounded independently; global ordering/pagination is applied below.
    // All SQL parameters are bound and each query has an explicit athlete predicate.
    const cap = filters.limit + filters.offset + 1
    return database().transaction(principal.subject, async tx => {
      const { rows: athletes } = await tx.query<Athlete>(
        'SELECT id, time_zone FROM stunna.athletes WHERE auth0_sub=$1', [principal.subject],
      )
      const athlete = athletes[0]
      if (!athlete) return { records: [] as TrainingHistoryItem[], hasMore: false, limit: filters.limit, offset: filters.offset, timeZone: null }
      if (filters.exerciseKey) return readExerciseHistory(tx, athlete, filters, filters.exerciseKey, includeIntervals)
      const params = [
        athlete.id, filters.fromDate ?? null, filters.toDate ?? null,
        athlete.time_zone, filters.query?.toLowerCase() ?? null, cap,
      ]
      const output: TrainingHistoryItem[] = []

      if (filters.category === 'all' || filters.category === 'benchmarks' || filters.category === 'workouts') {
        const { rows } = await tx.query<BenchmarkRow>([
          'SELECT id, exercise_key, performed_at, performance, source, verification_status, comparison_context, source_reference',
          `FROM stunna.exercise_benchmarks b WHERE athlete_id=$1 AND ${currentBenchmark}`,
          'AND ($2::date IS NULL OR (performed_at AT TIME ZONE $4::text)::date >= $2::date)',
          'AND ($3::date IS NULL OR (performed_at AT TIME ZONE $4::text)::date <= $3::date)',
          "AND ($5::text IS NULL OR POSITION($5 IN LOWER(exercise_key || ' ' || COALESCE(comparison_context,'') || ' ' || performance::text || ' ' || COALESCE(source_reference,''))) > 0)",
          'ORDER BY performed_at DESC, id ASC LIMIT $6',
        ].join(' '), params)
        for (const r of rows) {
          // Import source identifiers may encode :noon to document a deterministic
          // Chicago 12 PM date anchor, not an observed historical start time.
          const standardized = r.source === 'reviewed_import' && !!r.source_reference?.includes(':noon')
          output.push({
            id: r.id, category: 'benchmark',
            date: itemDate(r.performed_at, athlete.time_zone),
            timestamp: instant(r.performed_at),
            timePrecision: (r.performance as {anchor?:string})?.anchor==='recorded'?'recorded':standardized ? 'standardized_noon' : 'stored',
            label: r.exercise_key, source: r.source,
            sourceReference: r.source_reference,
            details: { canonicalKey:canonicalKey(r.exercise_key), performance: r.performance, verificationStatus: r.verification_status, comparisonContext: r.comparison_context },
          })
        }
      }
      if (filters.category === 'all' || filters.category === 'workouts') {
        const { rows } = await tx.query<WorkoutRow>([
          `SELECT a.id, ${recoveryReceipt} AS recovery,${reportingDay('$4')}::text AS report_day,${performed} AS started_at,a.started_at AS original_at,p.kind AS original_kind,correction.event,a.completed_at,${historicalStatus} AS status,a.notes,a.rpe,a.source,${modality} AS kind,p.purpose,p.source AS plan_source,p.id AS plan_id,a.prescription_revision IS NOT NULL AS pinned`,
          'FROM stunna.actual_sessions a JOIN stunna.planned_sessions p',
          `ON p.id=a.planned_session_id AND p.athlete_id=a.athlete_id ${eventJoin}`,
          'WHERE a.athlete_id=$1',
          `AND ($2::date IS NULL OR ${reportingDay('$4')} >= $2::date)`,
          `AND ($3::date IS NULL OR ${reportingDay('$4')} <= $3::date)`,
          `AND ($5::text IS NULL OR POSITION($5 IN LOWER(${modality} || ' ' || p.purpose || ' ' || COALESCE(a.notes,''))) > 0)`,
          `ORDER BY report_day DESC,${performed} DESC,a.id ASC LIMIT $6`,
        ].join(' '), params)
        for (const r of rows) output.push({
          id: r.id, category: 'workout', date: r.report_day,
          timestamp: instant(r.started_at), label: r.kind, ...workoutProvenance({...r,started_at:r.original_at??r.started_at}),
          ...(r.event?.anchor==='chicago-noon'?{timePrecision:'standardized_noon' as const}:r.event?.anchor==='recorded'?{timePrecision:'recorded' as const}:{}),
          details: { ...(r.recovery && {recovery:r.recovery}),originalStartedAt:instant(r.original_at??r.started_at),originalKind:r.original_kind,eventCorrection:r.event,actualSource:r.source, planSource:r.plan_source, plannedSessionId:r.plan_id, status: r.status, purpose: r.purpose, notes: r.notes, rpe: r.rpe,
            completedAt: r.completed_at ? instant(r.completed_at) : null,
            resultsTool: 'get_saved_workout_results', sessionId: r.id },
        })
      }
      if (filters.category === 'all' || filters.category === 'measurements') {
        const { rows } = await tx.query<MeasurementRow>([
          `SELECT id,kind,value,unit,measured_at,time_zone,source,revision,${measurementReview} AS review,${normalizedMeasurement} AS normalized`,
          `FROM stunna.body_measurements m WHERE athlete_id=$1 AND ${currentMeasurement}`,
          'AND ($2::date IS NULL OR (measured_at AT TIME ZONE time_zone)::date >= $2::date)',
          'AND ($3::date IS NULL OR (measured_at AT TIME ZONE time_zone)::date <= $3::date)',
          "AND ($4::text IS NULL OR POSITION($4 IN LOWER(kind || ' ' || unit)) > 0)",
          'ORDER BY (measured_at AT TIME ZONE time_zone)::date DESC,measured_at DESC,id ASC LIMIT $5',
        ].join(' '), [params[0],params[1],params[2],params[4],params[5]])
        for (const r of rows) output.push({
          id: r.id, category: 'measurement', date: itemDate(r.measured_at, r.time_zone),
          timestamp: instant(r.measured_at), timePrecision:r.review?.anchor==='chicago-noon'?'standardized_noon':'stored',
          label: r.kind, source: r.source, sourceReference:r.review?.source??null,
          details: { value: r.value, unit: r.unit, revision: r.revision, measurementTimeZone: r.time_zone, imperial:measurementPoint(r).value, imperialUnit:r.kind==='weight'?'lb':'in' },
        })
      }
      if (filters.category === 'all' || filters.category === 'blocks') {
        const { rows } = await tx.query<BlockRow>([
          "SELECT b.id,COALESCE(context.context#>>'{strategy,plan,title}',b.title) AS title,COALESCE(context.context#>>'{strategy,plan,objectives}',b.goal) AS goal,b.starts_on::text AS starts_on,COALESCE(context.context#>>'{strategy,endsOn}',b.ends_on::text) AS ends_on,b.source,",
          'context.context,context.revision AS methodology_revision',
          'FROM stunna.training_blocks b LEFT JOIN LATERAL',
          '(SELECT context, revision FROM stunna.block_context_revisions',
          'WHERE athlete_id=b.athlete_id AND block_id=b.id AND approved_at<=transaction_timestamp() ORDER BY revision DESC LIMIT 1) context ON true',
          'WHERE b.athlete_id=$1',
          "AND ($2::date IS NULL OR COALESCE((context.context#>>'{strategy,endsOn}')::date,b.ends_on) >= $2::date)",
          'AND ($3::date IS NULL OR b.starts_on <= $3::date)',
          "AND ($4::text IS NULL OR POSITION($4 IN LOWER(b.title || ' ' || b.goal || ' ' || COALESCE(context.context::text,''))) > 0)",
          'ORDER BY b.starts_on DESC,b.id ASC LIMIT $5',
        ].join(' '), [params[0],params[1],params[2],params[4],params[5]])
        for (const r of rows) output.push({
          id: r.id, category: 'block', date: r.starts_on,
          timestamp: null, timePrecision: 'stored',
          label: r.title, source: r.source, sourceReference: null,
          details: { startsOn: r.starts_on, endsOn: r.ends_on, goal: r.goal,
            hasCoachingHandoff: !!r.context && typeof r.context==='object' && 'coachingHandoff' in r.context,
            methodology: r.context ?? null, methodologyRevision: r.methodology_revision },
        })
      }

      // Stable order ensures bounded pages and repeatable reads across fresh MCP chats.
      output.sort((a,b) => b.date.localeCompare(a.date)
        || (b.timestamp ?? '').localeCompare(a.timestamp ?? '')
        || a.category.localeCompare(b.category) || a.id.localeCompare(b.id))
      const records = output.slice(filters.offset, filters.offset + filters.limit)
      return { records, hasMore: output.length > filters.offset + filters.limit,
        limit: filters.limit, offset: filters.offset, timeZone: athlete.time_zone }
    })
  }
}
