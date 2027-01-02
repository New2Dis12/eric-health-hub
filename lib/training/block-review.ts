import { cancelledPlan } from './cancellation'
import 'server-only'
import { z } from 'zod'
import { assertTrainingAccess, type TrainingPrincipal } from './auth'
import { getTrainingDatabase } from './database'
import { localTrainingDate, moveTrainingDate, type CoachingHandoff } from './context-models'
import { eventJoin, historicalStatus, modality, recoveryReceipt, reportingDay } from './effective-history'
import { latestStrategies, type StrategyRow } from './strategy'
import { standaloneCardio } from './standalone-cardio'
import type { SessionSnapshot } from './session'

export function weekNumber(start: string, date: string) {
  return 1 + Math.floor((Date.parse(date) - Date.parse(start)) / 604800000)
}

type Slot = {
  planned: string
  kind: string
  purpose: string
  exercises: SessionSnapshot['exercises'] | null
  done: string | null
  actualKind: string
  imported: boolean
  unplannedRecovery?: boolean
}

type Counts = { planned: number; completed: number; future: number; extra: number }
type Week = { number: number; start: string; rest: string[]; counts: Map<string, Counts> }

// Plans and completions have distinct clocks. A moved session contributes once to
// each column, on the date appropriate to that column. No join to device links.
export function execution(slots: Slot[], start: string, end: string, today: string) {
  const weeks = new Map<number, Week>()
  function week(date: string) {
    const number = weekNumber(start, date)
    if (!weeks.has(number))
      weeks.set(number, {
        number,
        start: moveTrainingDate(start, (number - 1) * 7),
        rest: [],
        counts: new Map(),
      })
    return weeks.get(number)!
  }
  function count(date: string, key: string) {
    const counts = week(date).counts
    if (!counts.has(key)) counts.set(key, { planned: 0, completed: 0, future: 0, extra: 0 })
    return counts.get(key)!
  }
  for (const slot of slots) {
    const { planned, done, exercises, kind } = slot
    const sport = exercises && standaloneCardio({ kind, exercises })
    const rest =
      !exercises?.length && kind === 'other' && /^(?:full )?rest(?: day)?[.!]?$/i.test(slot.purpose.trim())
    const scheduled = planned >= start && planned <= end && !slot.imported && !slot.unplannedRecovery && !rest
    if (scheduled) {
      const entry = count(planned, sport || kind)
      if (planned > today) entry.future++
      else entry.planned++
    } else if (rest && planned >= start && planned <= end) week(planned).rest.push(planned)
    if (done && done >= start && done <= end && done <= today) {
      const entry = count(done, slot.actualKind === 'other' && sport ? sport : slot.actualKind)
      if (scheduled && planned <= today) entry.completed++
      else entry.extra++
    }
  }
  return [...weeks.values()].sort((a, b) => b.number - a.number)
}

export async function readBlockReview(
  principal: TrainingPrincipal,
  requested?: string,
  database = getTrainingDatabase,
  now = () => new Date(),
) {
  assertTrainingAccess(principal, 'training.read')
  if (requested !== undefined && !z.uuid().safeParse(requested).success) return null
  return database().transaction(principal.subject, async (tx) => {
    const {
      rows: [owner],
    } = await tx.query<{ id: string; time_zone: string }>(
      'SELECT id,time_zone FROM stunna.athletes WHERE auth0_sub=$1',
      [principal.subject],
    )
    if (!owner) return null
    const today = localTrainingDate(now(), owner.time_zone)
    const { rows: blocks } = await tx.query<StrategyRow>(
      `
      WITH blocks AS (${latestStrategies})
      SELECT * FROM blocks WHERE strategy->>'startsOn' <= $2
      AND (strategy->>'status'='active' OR (strategy->>'status'='closed' AND strategy->>'endsOn' <= $2))
      ORDER BY strategy->>'startsOn' DESC,id`,
      [owner.id, today],
    )
    const previous = blocks.filter((b) => b.strategy.status === 'closed')
    if (requested === undefined) return { previous, detail: null }
    const block = blocks.find((b) => b.id === requested)
    if (!block) return null
    const { startsOn: start, endsOn: end } = block.strategy
    const through = end < today ? end : today
    const params = [owner.id, start, end, owner.time_zone, through]
    const { rows: slots } = await tx.query<Slot>(
      `
      WITH slots AS (
        SELECT COALESCE(p.planned_on,(p.scheduled_at AT TIME ZONE p.time_zone)::date)::text AS planned,
          p.kind,p.purpose,p.source='reviewed_import' AS imported,
          CASE WHEN p.kind='mobility' AND a.id IS NOT NULL THEN (${recoveryReceipt}->>'linked')='false' END AS "unplannedRecovery",
          COALESCE(a.prescription_snapshot->'exercises',rx.exercises) AS exercises,
          CASE WHEN ${historicalStatus}='completed' THEN ${reportingDay('$4')}::text END AS done,
          ${modality} AS "actualKind"
        FROM stunna.planned_sessions p
        LEFT JOIN stunna.actual_sessions a ON a.athlete_id=p.athlete_id AND a.planned_session_id=p.id
        ${eventJoin}
        LEFT JOIN LATERAL (SELECT exercises FROM stunna.prescription_revisions
          WHERE athlete_id=p.athlete_id AND planned_session_id=p.id AND approved_at<=transaction_timestamp()
          ORDER BY revision DESC LIMIT 1) rx ON true
        WHERE p.athlete_id=$1 AND NOT ${cancelledPlan}
      )
      SELECT * FROM slots WHERE planned BETWEEN $2 AND $3 OR done BETWEEN $2 AND $5
      ORDER BY planned`,
      params,
    )
    // The handoff lives on the following week's intent, sometimes in the next
    // block. Attribute it to the reviewed week, including a final closeout.
    const { rows: reviews } = await tx.query<{ handoff: CoachingHandoff }>(
      `
      WITH weekly AS (
        SELECT DISTINCT ON (block_id) block_id,context,approved_at FROM stunna.block_context_revisions
        WHERE athlete_id=$1 AND approved_at<=transaction_timestamp() ORDER BY block_id,revision DESC
      ), notes AS (
        SELECT context->'coachingHandoff' AS handoff,
          context#>>'{coachingHandoff,reviewedWeekStartsOn}' AS reviewed,approved_at,block_id
        FROM weekly WHERE context ? 'coachingHandoff'
      )
      SELECT DISTINCT ON (reviewed) handoff FROM notes
      WHERE reviewed BETWEEN $2 AND $3 ORDER BY reviewed DESC,approved_at DESC,block_id`,
      [owner.id, start, through],
    )
    const { rows: assessments } = await tx.query<{ assessment: string; date: string }>(
      `
      SELECT context#>>'{strategy,assessment}' AS assessment,(approved_at AT TIME ZONE $3)::date::text AS date
      FROM stunna.block_context_revisions WHERE athlete_id=$1 AND block_id=$2
      AND approved_at<=transaction_timestamp() AND context->>'action'='assess' ORDER BY revision DESC`,
      [owner.id, block.id, owner.time_zone],
    )
    const next = blocks.find((b) => b.strategy.predecessorId === block.id)
    return {
      previous,
      detail: {
        block,
        through,
        today,
        weeks: execution(slots, start, end, today),
        reviews,
        assessments,
        next,
      },
    }
  })
}
