import { cancelledPlan } from './cancellation'
import { recoveryReceipt, type RecoveryReceipt } from './effective-history'
import { legacyOverview } from './legacy-overview'
import { estimateDuration, weekLabel } from './planning'
import { planningHistory } from './planning-history'
import 'server-only'
import {canonicalKey,matchingKeys} from './identity'
import {currentBenchmark} from './effective-history'
import { readStrategicContinuity } from './strategy'
import { ApiError } from '../private-api'
import { assertTrainingAccess, type TrainingPrincipal } from './auth'
import { getTrainingDatabase, type TrainingDatabase } from './database'
import {
  type CoachingHandoff, benchmarkPerformance, savedMethodology, workoutOverview, contextInput, localTrainingDate, moveTrainingDate, prescriptionExercisesFor, trainingWeek,
} from './context-models'

type ScheduleRow = {
  cancelled?:boolean;
  recovery: RecoveryReceipt|null
  actual_id: string|null
  plan_source: string
  id: string
  kind: string
  purpose: string
  scheduled_at: Date | string | null
  planned_on: string | null
  block_title: string
  block_goal: string
  revision: number | null
  title: string | null
  overview: unknown
  exercises: unknown
  change_reason: string | null
  approved_at: Date | string | null
  source: string | null
  approval_note: string | null
  methodology_revision: number | null
  methodology: unknown
}
const maxWorkoutsPerDay = 8

export function createTrainingContextReader(database: () => TrainingDatabase, now = () => new Date()) {
  return async (principal: TrainingPrincipal, input: unknown, calendarStart: 0 | 1 = 0) => {
    if (process.env.STUNNA_ENABLED !== 'true') throw new ApiError(404, 'Not found')
    assertTrainingAccess(principal, 'training.read')
    const parsed = contextInput.safeParse(input)
    if (!parsed.success) throw new ApiError(400, 'Use a valid date in YYYY-MM-DD format')

    return database().transaction(principal.subject, async tx => {
      const identity = await tx.query<{
        id: string; time_zone: string; show_previous: boolean | null; training_focus: string | null
      }>(`SELECT a.id, a.time_zone, pref.show_previous, pref.training_focus
        FROM stunna.athletes a LEFT JOIN stunna.training_preferences pref ON pref.athlete_id=a.id
        WHERE a.auth0_sub=$1`, [principal.subject])
      const athlete = identity.rows[0]
      const timeZone = athlete?.time_zone ?? 'UTC'
      const today = localTrainingDate(now(), timeZone)
      const date = parsed.data.date ?? today
      const dates = trainingWeek(date,calendarStart)
      const preferences = {
        showPrevious: athlete?.show_previous ?? true,
        trainingFocus: athlete?.training_focus ?? null,
      }
      const weekParams = [athlete?.id, dates[0], moveTrainingDate(dates[6], 1), timeZone]
      const { rows: days } = athlete ? await tx.query<{ day: string; count: number }>(`
        SELECT COALESCE(to_char(planned_on, 'YYYY-MM-DD'),
          to_char(timezone($4, scheduled_at), 'YYYY-MM-DD')) AS day, count(*)::int AS count
        FROM stunna.planned_sessions p WHERE athlete_id=$1 AND NOT ${cancelledPlan}
          AND ((planned_on >= $2::date AND planned_on < $3::date)
            OR (planned_on IS NULL AND scheduled_at >= ($2::date::timestamp AT TIME ZONE $4)
              AND scheduled_at < ($3::date::timestamp AT TIME ZONE $4)))
        GROUP BY 1`, weekParams) : { rows: [] }
      const calendar = dates.map(day => ({ date: day, workoutCount: days.find(row => row.day === day)?.count ?? 0 }))
      const { rows: page } = athlete ? await tx.query<ScheduleRow>(`
        SELECT ${cancelledPlan} AS cancelled, p.id, p.kind, p.purpose, p.source AS plan_source,a.id AS actual_id,
          CASE WHEN a.id IS NOT NULL THEN ${recoveryReceipt} END AS recovery, p.scheduled_at, p.planned_on::text AS planned_on, b.title AS block_title, b.goal AS block_goal,
          r.revision, r.title, r.overview, r.exercises, r.change_reason, r.approved_at, r.source, r.approval_note, m.context AS methodology, m.revision AS methodology_revision
        FROM stunna.planned_sessions p
        LEFT JOIN stunna.actual_sessions a ON a.athlete_id=p.athlete_id AND a.planned_session_id=p.id
        JOIN stunna.training_blocks b ON b.athlete_id=p.athlete_id AND b.id=p.block_id
        LEFT JOIN LATERAL (
          SELECT revision, title, overview, exercises, change_reason, approved_at, source, approval_note
          FROM stunna.prescription_revisions
          WHERE athlete_id=p.athlete_id AND planned_session_id=p.id AND approved_at <= transaction_timestamp()
          ORDER BY revision DESC LIMIT 1
        ) r ON true
        LEFT JOIN LATERAL (
          SELECT context, revision FROM stunna.block_context_revisions
          WHERE athlete_id=p.athlete_id AND block_id=p.block_id AND approved_at <= transaction_timestamp()
          ORDER BY revision DESC LIMIT 1
        ) m ON true
        WHERE p.athlete_id=$1
          AND (p.planned_on=$2::date OR (p.planned_on IS NULL
            AND p.scheduled_at >= ($2::date::timestamp AT TIME ZONE $3)
            AND p.scheduled_at < (($2::date + 1)::timestamp AT TIME ZONE $3)))
        ORDER BY cancelled, (r.revision IS NULL AND a.id IS NULL), p.scheduled_at NULLS LAST, p.id LIMIT $4`,
        [athlete.id, date, timeZone, maxWorkoutsPerDay+1]) : { rows: [] }
      // Calendar markers count active plans. Page overflow includes compact cancellations too.
      const rows=page.slice(0,maxWorkoutsPerDay)
      const exerciseLists = rows.map(row => row.revision === null ? [] : prescriptionExercisesFor(row.kind).parse(row.exercises))
      // Read newest first for each exact prescription context. A legacy narrative
      // can carry a verified flag without satisfying the typed performance contract.
      type Previous = {date:string; performance:ReturnType<typeof benchmarkPerformance.parse>;
        source:string; sourceReference:string|null; verification:'verified'}
      const previous = new Map<string, Previous>()
      const comparisons = new Map(exerciseLists.flat().map(e => {
        const pair = [canonicalKey(e.key), e.comparisonContext ?? '']
        return [JSON.stringify(pair), pair]
      }))
      if (athlete && preferences.showPrevious) {
        let cursorTime:string|null = null, cursorId:string|null = null
        while (comparisons.size) {
          type Observation = {id:string; exercise_key:string; comparison_context:string; performed_at:string;
            performance:unknown; source:string; source_reference:string|null}
          const pairs = [...comparisons.values()].flatMap(([key,context])=>matchingKeys(key).map(k=>[k,context]))
          const page: { rows:Observation[] } = await tx.query<Observation>(`
            SELECT id,exercise_key,comparison_context,performed_at::text,performance,source,source_reference
            FROM stunna.exercise_benchmarks b
            WHERE athlete_id=$1 AND verification_status='verified' AND ${currentBenchmark}
              AND (exercise_key,comparison_context) IN (SELECT * FROM unnest($2::text[],$3::text[]))
              AND performed_at < ($4::date::timestamp AT TIME ZONE $5) AND performed_at <= transaction_timestamp()
              AND ($6::timestamptz IS NULL OR (performed_at,id)<($6::timestamptz,$7::uuid))
            ORDER BY b.performed_at DESC,id DESC LIMIT 64`,
            [athlete.id,pairs.map(p=>p[0]),pairs.map(p=>p[1]),date,timeZone,cursorTime,cursorId])
          for (const row of page.rows) {
            const key = JSON.stringify([canonicalKey(row.exercise_key),row.comparison_context])
            if (!comparisons.has(key)) continue
            const parsed = benchmarkPerformance.safeParse(row.performance)
            if (!parsed.success) continue
            const {sets,reps,durationSeconds,target,targets,rpe} = parsed.data
            if (!(sets || reps || durationSeconds || target || targets?.some(t=>t.range) || rpe)) continue
            previous.set(key,{date:localTrainingDate(new Date(row.performed_at),timeZone),
              performance:parsed.data, source:row.source, sourceReference:row.source_reference, verification:'verified'})
            comparisons.delete(key)
          }
          if (page.rows.length < 64) break
          const last = page.rows[page.rows.length-1]
          cursorTime = last.performed_at
          cursorId = last.id
        }
      }

      // Weekly context is recoverable even on rest days. Inspect each block's
      // latest approved revision before testing whether it contains a handoff.
      const {rows:weeklyHandoffs} = athlete ? await tx.query<{blockId:string; weekStartsOn:string; revision:number; coachingHandoff:CoachingHandoff}>(`
        SELECT b.id AS "blockId", b.starts_on::text AS "weekStartsOn", r.revision, r.context->'coachingHandoff' AS "coachingHandoff"
        FROM stunna.training_blocks b JOIN LATERAL (
          SELECT revision,context FROM stunna.block_context_revisions
          WHERE athlete_id=b.athlete_id AND block_id=b.id AND approved_at<=transaction_timestamp()
          ORDER BY revision DESC LIMIT 1
        ) r ON true
        WHERE b.athlete_id=$1 AND $2::date BETWEEN b.starts_on AND b.ends_on AND r.context ? 'coachingHandoff'
        ORDER BY b.starts_on DESC,b.id LIMIT 8`,[athlete.id,date]) : {rows:[]}
      // Resolve the selected date independently of the Sunday display strip.
      // Weekly blocks may start on Monday in older plans, including rest days.
      const weeks = athlete ? (await tx.query<{title:string; context:unknown}>(`
        SELECT b.title,m.context FROM stunna.training_blocks b
        JOIN LATERAL (
          SELECT context FROM stunna.block_context_revisions
          WHERE athlete_id=b.athlete_id AND block_id=b.id AND approved_at<=transaction_timestamp()
          ORDER BY revision DESC LIMIT 1
        ) m ON true WHERE b.athlete_id=$1 AND $2::date BETWEEN b.starts_on AND b.ends_on
          AND m.context ? 'weeklyStructure'
        ORDER BY b.starts_on DESC,b.id LIMIT 2`,[athlete.id,date])).rows : []
      const labels = new Set((weeks.length ? weeks.map(w=>w.title) :
        rows.filter(row=>row.methodology || row.block_title!==row.title).map(row=>row.block_title)).map(weekLabel))
      const selected = weeks.length===1 ? savedMethodology.parse(weeks[0].context) : null
      const selectedWeek = {
        label: labels.size===1 ? [...labels][0] : null,
        methodology: selected && {
          weeklyStructure:selected.weeklyStructure, progressionRules:selected.progressionRules,
        },
      }
      const summaries = rows.map(row=>row.overview === null ? null : workoutOverview.parse(row.overview))
      const history = athlete && summaries.some(overview=>!overview?.expectedDurationMinutes)
        ? await planningHistory(tx,athlete.id,date,timeZone) : []
      const scheduleWorkouts = rows.map((row, index) => {
        const saved = row.methodology ? savedMethodology.parse(row.methodology) : null
        const overviews = saved?.overviews
        const methodology = saved && {
          weeklyStructure:saved.weeklyStructure, progressionRules:saved.progressionRules,
          sourceReferences:saved.sourceReferences,
          ...(saved.coachingHandoff && {coachingHandoff:saved.coachingHandoff}),
          ...(saved.strategicBlockId && {strategicBlockId:saved.strategicBlockId}),
          revision:row.methodology_revision!,
        }
        const intent = overviews?.[row.id]
        // Publication may replace the recurring workout while retaining the plan ID.
        const legacy = !intent && row.planned_on ? legacyOverview(row.purpose,row.block_title) : undefined
        const title = row.revision !== null ? row.title :
          intent?.title ?? (legacy?.comparable ? legacy.title : undefined)
        const estimate = title && !summaries[index]?.expectedDurationMinutes
          ? estimateDuration({kind:row.kind,title,block:row.block_title},history) : undefined
        return {
          ...(row.recovery && {recovery:row.recovery}),
          ...(row.cancelled && {cancelled:true}),
          ...(row.actual_id && {hasSession:true}),
          ...(!row.cancelled && row.kind==='mobility' && row.plan_source==='manual' && !row.actual_id && {canLogRecovery:true}),
          ...(intent && {intent}),
          ...(estimate && {estimate}),
          id: row.id,
          kind: row.kind,
          purpose: row.purpose,
          scheduledAt: row.scheduled_at ? new Date(row.scheduled_at).toISOString() : null,
          trainingDate: row.planned_on ? row.planned_on : localTrainingDate(new Date(row.scheduled_at!), timeZone),
          block: { title: row.block_title, goal: row.block_goal, methodology },
          prescription: row.revision === null ? null : {
            revision: row.revision,
            title: row.title!,
            overview: summaries[index],
            reason: row.change_reason!,
            approvedAt: new Date(row.approved_at!).toISOString(),
            source: row.source!,
            approvalNote: row.approval_note,
            exercises: exerciseLists[index].map((exercise, position) => ({
              ...exercise, position: position + 1, previous: previous.get(JSON.stringify([canonicalKey(exercise.key), exercise.comparisonContext ?? ''])) ?? null,
            })),
          },
        }
      })
      // Keep the legacy workouts[].scheduledAt ISO-string contract unchanged.
      // Date-only intent has no scheduled time and is exposed additively.
      return {
        date, today, timeZone, calendar, preferences, weeklyHandoffs, selectedWeek,
        strategicBlocks:athlete ? await readStrategicContinuity(tx,athlete.id,date) : {active:null,priorCloseout:null,weeklyHandoffs:[]},
        hasMoreWorkouts: page.length > maxWorkoutsPerDay,
        workouts: scheduleWorkouts.filter((row): row is typeof row & { scheduledAt: string } => row.scheduledAt !== null),
        dateOnlyWorkouts: scheduleWorkouts.filter((row): row is typeof row & { scheduledAt: null } => row.scheduledAt === null),
      }
    })
  }
}

export const getTrainingContext = createTrainingContextReader(getTrainingDatabase)
export type TrainingContext = Awaited<ReturnType<typeof getTrainingContext>>
