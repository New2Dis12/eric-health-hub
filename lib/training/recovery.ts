import { cancelledPlan } from './cancellation'
import 'server-only'
import { randomUUID } from 'node:crypto'
import { ApiError } from '../private-api'
import type { Queryable } from './database'
import type { TrainingCommand } from './models'
import { localTrainingDate } from './context-models'
import { startWorkout } from './session'

type Input = Extract<TrainingCommand, {operation:'log_recovery'}>
type Audit = (entity:string, id:string, before:number|null, after?:number)=>Promise<void>

// Called only inside the existing athlete-locked, idempotent write transaction.
export async function logRecovery(tx:Queryable, owner:string, input:Input, audit:Audit, now:Date) {
  const start = new Date(input.startedAt)
  const end = new Date(start.getTime() + input.minutes * 60000)
  if (start.getUTCSeconds() || start.getUTCMilliseconds() ||
      localTrainingDate(start,input.timeZone)!==input.date || end>now)
    throw new ApiError(400,'Enter a valid local start time and a workout that has already finished.')

  const {rows:day} = await tx.query(`SELECT ${cancelledPlan} AS cancelled,p.id,p.kind,p.source,a.id AS actual,
    (SELECT max(revision) FROM stunna.prescription_revisions r WHERE r.athlete_id=p.athlete_id
      AND r.planned_session_id=p.id) AS revision
    FROM stunna.planned_sessions p JOIN stunna.athletes t ON t.id=p.athlete_id
    LEFT JOIN stunna.actual_sessions a ON a.athlete_id=p.athlete_id AND a.planned_session_id=p.id
    WHERE p.athlete_id=$1 AND COALESCE(p.planned_on,(p.scheduled_at AT TIME ZONE t.time_zone)::date)=$2::date`,
    [owner,input.date])
  const matches=day.filter(p=>!p.cancelled && p.kind==='mobility' && !p.actual && p.source==='manual')
  const plan=matches.find(p=>p.id===input.plan?.id)
  if (input.plan && (!plan || (plan.revision??0)!==input.plan.revision))
    throw new ApiError(409,'That mobility plan changed or already has a session. Reload the calendar.')
  if (!plan && day.filter(p=>!p.cancelled).length>=8) throw new ApiError(409,'This day is full. Select an existing mobility plan.')
  const overlap=await tx.query(`SELECT a.id FROM stunna.actual_sessions a JOIN stunna.planned_sessions p
    ON p.athlete_id=a.athlete_id AND p.id=a.planned_session_id
    WHERE a.athlete_id=$1 AND p.kind='mobility' AND a.started_at < $3 AND
      (a.completed_at > $2 OR (a.completed_at IS NULL AND a.started_at >= $2)) LIMIT 1`,[owner,start,end])
  if (overlap.rows.length) throw new ApiError(409,'A mobility session already exists at that time. Check the calendar.')

  const title = [input.activity,input.classTitle].filter(Boolean).join(' — ')
  const notes = input.notes
  const plannedSessionId:string=plan?.id ?? randomUUID()
  if (!plan) {
    // Date-only identity for this actual. No weekly methodology or executable plan.
    const block=randomUUID()
    await tx.query(`INSERT INTO stunna.training_blocks(id,athlete_id,title,goal,starts_on,ends_on,source)
      VALUES($1,$2,'Manual recovery','Unplanned recovery activity',$3,$3,'manual')`,[block,owner,input.date])
    await audit('training_block',block,null)
    await tx.query(`INSERT INTO stunna.planned_sessions(id,athlete_id,block_id,planned_on,time_zone,kind,purpose,source)
      VALUES($1,$2,$3,$4,$5,'mobility',$6,'manual')`,[plannedSessionId,owner,block,input.date,input.timeZone,title])
    await audit('planned_session',plannedSessionId,null)
  }
  let actualSessionId=randomUUID() as string
  let sessionRevision=1
  if (plan?.revision) {
    // Reuse normal prescription pinning. Never mutate a pre-existing workout.
    const started=await startWorkout(tx,owner,{plannedSessionId,expectedPrescriptionRevision:plan.revision,expectedSessionRevision:0},'manual')
    if (!started.created) throw new ApiError(409,'Session already started.')
    actualSessionId=started.workout.id
    await audit('actual_session',actualSessionId,null)
    sessionRevision=2
    await tx.query(`UPDATE stunna.actual_sessions SET started_at=$3,completed_at=$4,status='completed',
      notes=$5,rpe=$6,revision=2,updated_at=now() WHERE athlete_id=$1 AND id=$2`,
      [owner,actualSessionId,start,end,notes,input.sessionRpe])
  } else {
    await tx.query(`INSERT INTO stunna.actual_sessions
      (id,athlete_id,planned_session_id,started_at,completed_at,status,notes,rpe,source)
      VALUES($1,$2,$3,$4,$5,'completed',$6,$7,'manual')`,
      [actualSessionId,owner,plannedSessionId,start,end,notes,input.sessionRpe])
  }
  await audit('actual_session',actualSessionId,sessionRevision===2?1:null,sessionRevision)
  return {plannedSessionId,actualSessionId,sessionRevision,completedAt:end.toISOString(),
    recovery:{title,minutes:input.minutes,linked:!!plan}}
}
