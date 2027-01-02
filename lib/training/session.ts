import { cancelledPlan } from './cancellation'
import {cardioContext,type Context} from './cardio/context'
import {standaloneCardio} from './standalone-cardio'
import {historicalStatus} from './effective-history'
import 'server-only'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ApiError } from '../private-api'
import { prescriptionExercisesFor, workoutOverview, type prescriptionExercises } from './context-models'
import type { Queryable } from './database'

export type SessionSnapshot = {
  title: string; kind: string; purpose: string; overview: z.infer<typeof workoutOverview> | null
  exercises: z.infer<typeof prescriptionExercises>
  occurrences: { id: string; exercise: number; key: string; type: string; block?: number; repeat?: number; segment?: number }[]
}
export type WorkoutSession = {
  historicalStatus?:string; id: string; revision: number; status: 'in_progress' | 'completed'; startedAt: string; completedAt?: string | null
  prescriptionRevision: number | null; snapshot: SessionSnapshot | null
}
export const workoutId = z.uuid()
const actualEffort = z.number().min(0).max(10).multipleOf(0.5)
export const effortError = 'Select a Session RPE from 0 to 10 in half-point increments to complete your workout.'
export const completeWorkoutFields = {
  cardio:cardioContext.optional(),
  sessionRpe: actualEffort,
  sessionId: workoutId,
  expectedSessionRevision: z.number().int().min(1).max(2147483646),
}
export const startWorkoutFields = {
  plannedSessionId: workoutId,
  expectedPrescriptionRevision: z.number().int().min(1).max(2147483646),
  expectedSessionRevision: z.number().int().min(0).max(2147483646),
}
export async function readWorkoutSession(tx: Queryable, athleteId: string, planId: string): Promise<WorkoutSession | null> {
  const { rows } = await tx.query(`SELECT id,revision,status,${historicalStatus} AS effective,started_at,completed_at,prescription_revision,prescription_snapshot
    FROM stunna.actual_sessions a WHERE athlete_id=$1 AND planned_session_id=$2`, [athleteId, planId])
  const row = rows[0]
  return row ? { ...(row.effective!==row.status && {historicalStatus:row.effective}), id: row.id, revision: row.revision, status: row.status, startedAt: new Date(row.started_at).toISOString(),
    completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
    prescriptionRevision: row.prescription_revision, snapshot: row.prescription_snapshot } : null
}
// Preview occurrence IDs are local to this read. Only startWorkout persists a snapshot.
export async function readApprovedPlan(tx: Queryable, athleteId: string, planId: string, expectedRevision?: number) {
  const { rows } = await tx.query(`SELECT p.kind,p.purpose,r.revision,r.title,r.overview,r.exercises
    FROM stunna.planned_sessions p JOIN LATERAL (
      SELECT revision,title,overview,exercises FROM stunna.prescription_revisions
      WHERE athlete_id=p.athlete_id AND planned_session_id=p.id AND approved_at<=transaction_timestamp()
      ORDER BY revision DESC LIMIT 1
    ) r ON true WHERE p.athlete_id=$1 AND p.id=$2 AND NOT ${cancelledPlan}`, [athleteId, planId])
  const row = rows[0]
  if (!row) throw new ApiError(404, 'Approved workout not found')
  if (expectedRevision !== undefined && row.revision !== expectedRevision) throw new ApiError(409, 'Prescription changed; reload before starting')
  const exercises = prescriptionExercisesFor(row.kind).parse(row.exercises)
  const occurrences: SessionSnapshot['occurrences'] = []
  exercises.forEach((exercise, index) => {
    const add = (type: string, values = {}) => {
      if (occurrences.length >= 4096) throw new ApiError(400, 'Prescription has too many execution items')
      occurrences.push({ id: randomUUID(), exercise: index, key: exercise.key, type, ...values })
    }
    add('exercise')
    exercise.warmups?.forEach((_, segment) => add('warmup', { segment }))
    exercise.intervalBlocks?.forEach((block, i) => {
      for (let repeat = 0; repeat < block.repeat; repeat++) block.segments.forEach((_, segment) => add('interval', { block: i, repeat, segment }))
    })
  })
  const snapshot: SessionSnapshot = { title: row.title, kind: row.kind, purpose: row.purpose,
    overview: row.overview === null ? null : workoutOverview.parse(row.overview), exercises, occurrences }
  return { snapshot, revision: Number(row.revision) }
}

export async function startWorkout(tx: Queryable, athleteId: string, input: z.infer<ReturnType<typeof startSchema>>, source: string) {
  const existing = await readWorkoutSession(tx, athleteId, input.plannedSessionId)
  if (existing) {
    // Zero allows concurrent first-start requests to converge, without mutating the session.
    if (input.expectedSessionRevision !== 0 && input.expectedSessionRevision !== existing.revision) throw new ApiError(409, 'Session changed; reload before retrying')
    return { workout: existing, created: false }
  }
  if (input.expectedSessionRevision !== 0) throw new ApiError(409, 'Session changed; reload before retrying')
  const {snapshot, revision} = await readApprovedPlan(tx, athleteId, input.plannedSessionId, input.expectedPrescriptionRevision)
  await tx.query(`INSERT INTO stunna.actual_sessions(id,athlete_id,planned_session_id,started_at,status,source,prescription_revision,prescription_snapshot)
    VALUES($1,$2,$3,transaction_timestamp(),'in_progress',$4,$5,$6)`,
    [randomUUID(), athleteId, input.plannedSessionId, source, revision, JSON.stringify(snapshot)])
  return { workout: (await readWorkoutSession(tx, athleteId, input.plannedSessionId))!, created: true }
}
const startSchema = () => z.object(startWorkoutFields)

// Only new commands reach this point after idempotent receipt lookup.
export async function completeWorkout(tx: Queryable, athleteId: string,
  input: { sessionId: string; expectedSessionRevision: number; sessionRpe?: number | null; cardio?: Context }) {
  const effort = actualEffort.safeParse(input.sessionRpe)
  const { rows } = await tx.query<{ id: string; revision: number; status: string; prescription_snapshot: SessionSnapshot | null }>(
    'SELECT id,revision,status,prescription_snapshot FROM stunna.actual_sessions WHERE athlete_id=$1 AND id=$2 FOR UPDATE',
    [athleteId, input.sessionId])
  const session = rows[0]
  if (!session) throw new ApiError(404, 'Session not found')
  if (!session.prescription_snapshot) throw new ApiError(409, 'Unpinned session cannot be completed in the player')
  if (!effort.success && (session.prescription_snapshot.kind!=='mobility' || input.sessionRpe!=null)) throw new ApiError(400, effortError)
  if (session.status !== 'in_progress') throw new ApiError(409, 'Session already finalized; reload saved results')
  if (session.revision !== input.expectedSessionRevision) throw new ApiError(409, 'Session revision conflict; reload before completion')
  if(input.cardio && standaloneCardio(session.prescription_snapshot)!==input.cardio.sport)
    throw new ApiError(400,'Cardio evidence must match the pinned sport')
  const completed = await tx.query<{ revision: number; completed_at: Date }>(
    `UPDATE stunna.actual_sessions
      SET status='completed', completed_at=GREATEST(transaction_timestamp(),started_at),
          rpe=$4, revision=revision+1, updated_at=transaction_timestamp()
      WHERE athlete_id=$1 AND id=$2 AND revision=$3 AND status='in_progress'
      RETURNING revision,completed_at`, [athleteId, input.sessionId, input.expectedSessionRevision, effort.data ?? null])
  if (!completed.rows[0]) throw new ApiError(409, 'Session changed; reload before completion')
  return { ...(input.cardio && {cardio:input.cardio}), actualSessionId: input.sessionId, sessionRevision: completed.rows[0].revision,
    completedAt: new Date(completed.rows[0].completed_at).toISOString() }
}
