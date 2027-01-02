import { mobilityBouts } from './mobility-bouts'
import { recoveryReceipt, type RecoveryReceipt } from './effective-history'
import {historicalStatus,eventJoin,reviewedSets} from './effective-history'
import {normalizeActual} from './canonical'
import {canonicalKey} from './identity'
import 'server-only'
import { strengthExercise } from './strength-exercise'
import { readSourceResult } from './source-evidence'
import { randomUUID } from 'node:crypto'
import { ApiError } from '../private-api'
import type { Queryable } from './database'
import type { SessionSnapshot } from './session'
import type { LogEntry, LogInput, LogValue, SessionResults } from './logging-models'

export async function readResults(tx: Queryable, athlete: string, session: string, history: boolean, limit: number, offset: number, reviewOffset?:number): Promise<SessionResults> {
  // Independent review cursor. Include the first batch only on the first entry
  // page. A lookahead distinguishes the last batch without counting all rows.
  const start=reviewOffset ?? 0
  const size=Math.min(25,limit)
  const { rows } = await tx.query(`SELECT a.id,${recoveryReceipt} AS recovery,a.revision,a.status,a.notes,a.rpe,a.prescription_revision,a.prescription_snapshot,${historicalStatus} AS historical_status,
    correction.event,(SELECT jsonb_agg(patch ORDER BY patch->>'occurrenceId',(patch->>'ordinal')::int) FROM (
      SELECT patch FROM (${reviewedSets}) r WHERE r.session_id=a.id AND r.patch ? 'actual'
      ORDER BY patch->>'occurrenceId',(patch->>'ordinal')::int LIMIT $3 OFFSET $4
    ) page) AS reviewed_sets
    FROM stunna.actual_sessions a ${eventJoin} WHERE a.athlete_id=$1 AND a.id=$2 FOR SHARE OF a`, [athlete, session, reviewOffset===undefined && offset>0 ? 0 : size+1, start])
  if (!rows[0]) throw new ApiError(404, 'Session not found')
  const reviews=rows[0].reviewed_sets
  const reviewPage=reviews?.length ? {reviewedSets:reviews.slice(0,size),
    nextReviewOffset:reviews.length>size ? start+size : null} : {}
  // Stable ordering: current items ordered by first item key, history by session revision.
  const entries = (await tx.query<LogEntry>(`SELECT id,item_key,kind,occurrence_id,set_ordinal,revision,session_revision,value,before_value,actor_sub,source,reason,recorded_at FROM (
    SELECT *, row_number() OVER (PARTITION BY item_key ORDER BY revision DESC) AS latest FROM stunna.session_entries
    WHERE athlete_id=$1 AND session_id=$2) e ${history ? '' : "WHERE latest=1 AND kind<>'workout_note'"}
    ORDER BY session_revision,id LIMIT $3 OFFSET $4`, [athlete,session,limit+1,offset])).rows
  const note = (await tx.query<{revision:number}>("SELECT revision FROM stunna.session_entries WHERE athlete_id=$1 AND session_id=$2 AND kind='workout_note' ORDER BY revision DESC LIMIT 1",[athlete,session])).rows[0]
  const snapshot = rows[0].prescription_snapshot as SessionSnapshot | null
  // Only top-level exercise occurrences have exercise-level doses. Variable
  // ordinals remain in workingSetPrescriptions, joined by the same occurrence ID.
  // Resolve across all pages so coaching can distinguish an omission from an
  // unlogged set even when the adjustment and the actuals are on different pages.
  const adjustments = (await tx.query<{occurrence_id:string; count:number; logged:number[]}>(`
    SELECT DISTINCT ON (c.occurrence_id) c.occurrence_id, (c.value->>'count')::int AS count,
      ARRAY(SELECT DISTINCT s.set_ordinal FROM stunna.session_entries s
        WHERE s.athlete_id=$1 AND s.session_id=$2 AND s.kind='strength_set'
          AND s.occurrence_id=c.occurrence_id ORDER BY s.set_ordinal) AS logged
    FROM stunna.session_entries c WHERE c.athlete_id=$1 AND c.session_id=$2 AND c.kind='set_count'
    ORDER BY c.occurrence_id,c.revision DESC`, [athlete,session])).rows
  const mapped = snapshot?.occurrences?.filter(o=>o.type==='exercise').map(o=>{
    const movement = snapshot.exercises?.[o.exercise]
    if (!movement || !o.id || movement.key!==o.key) return null
    const {key:exerciseKey,name,sets,reps,repsRange,durationSeconds,sideSeconds,target,targets,restSeconds,rpe,
      loadBasis,comparisonContext,equipment,optional,notes}=movement
    const adjustment=adjustments.find(a=>a.occurrence_id===o.id)
    return {...(adjustment && {adjustedSets:adjustment.count,loggedOrdinals:adjustment.logged}),occurrenceId:o.id,position:o.exercise+1,exerciseKey,...(canonicalKey(exerciseKey)!==exerciseKey && {canonicalKey:canonicalKey(exerciseKey)}),name,sets,reps,repsRange,durationSeconds,sideSeconds,
      target,targets,restSeconds,rpe,loadBasis,comparisonContext,equipment,optional,notes,...(movement.supersetPositions && {supersetPositions:movement.supersetPositions})}
  })
  const exercisePrescriptions = mapped?.length && mapped.length===snapshot?.exercises?.length &&
    mapped.every(m=>m!==null) && new Set(mapped.map(m=>m.position)).size===mapped.length &&
    new Set(mapped.map(m=>m.occurrenceId)).size===mapped.length ? mapped : null
  const workingSetPrescriptions = (snapshot?.occurrences ?? []).flatMap(occurrence => {
    if (occurrence.type !== 'exercise') return []
    const exercise = snapshot!.exercises?.[occurrence.exercise]
    return exercise?.workingSets ? [{occurrenceId:occurrence.id, exerciseKey:exercise.key, name:exercise.name,
      ...(exercise.loadBasis && {loadBasis:exercise.loadBasis}), workingSets:exercise.workingSets}] : []
  })
  return { ...(rows[0].recovery && {recovery:rows[0].recovery as RecoveryReceipt}), ...(rows[0].event && {eventCorrection:rows[0].event}), ...reviewPage, ...(rows[0].historical_status!==rows[0].status && {historicalStatus:rows[0].historical_status}),sessionRpe:rows[0].rpe, prescriptionRevision:rows[0].prescription_revision ?? null, exercisePrescriptions, ...(workingSetPrescriptions.length > 0 && {workingSetPrescriptions}), sourceResult: await readSourceResult(tx,athlete,session), notesRevision:note?.revision??0, sessionId:session, sessionRevision: rows[0].revision, status:rows[0].status, notes:rows[0].notes,
    entries:entries.slice(0,limit),nextOffset:entries.length>limit && offset+limit<=10000?offset+limit:null }
}

export async function logResult(tx: Queryable, athlete: string, command: LogInput, actor: string, source: 'browser'|'api', reason: string) {
  const { rows } = await tx.query('SELECT revision,status,notes,prescription_snapshot FROM stunna.actual_sessions WHERE athlete_id=$1 AND id=$2', [athlete,command.sessionId])
  const session=rows[0]
  if (!session) throw new ApiError(404, 'Session not found')
  if (session.status !== 'in_progress') throw new ApiError(409,'Finalized session is read only')
  if (session.revision !== command.expectedSessionRevision) throw new ApiError(409,'Session revision conflict')
  const snapshot=session.prescription_snapshot as SessionSnapshot | null
  if (!snapshot) throw new ApiError(409,'Session has no pinned prescription')
  const item=command.item
  const occurrenceId='occurrenceId' in item?item.occurrenceId:null
  const occurrence=snapshot.occurrences.find(o=>o.id===occurrenceId)
  if (item.kind !== 'workout_note') {
    if (!occurrence) throw new ApiError(400,'Unknown pinned occurrence')
    const exercise=snapshot.exercises[occurrence.exercise]
    if (item.kind === 'interval') {
      const segment=occurrence.type==='warmup'?exercise.warmups?.[occurrence.segment!]:
        occurrence.type==='interval'?exercise.intervalBlocks?.[occurrence.block!]?.segments[occurrence.segment!]:undefined
      if (!segment || !['run','row','bike','ski'].includes(segment.modality)) throw new ApiError(400,'Expected pinned endurance interval')
      for (const metric of item.actual.metrics) {
        if ((metric.metric==='rowing_split' || metric.metric==='stroke_rate') && segment.modality!=='row' ||
          metric.metric==='cycling_cadence' && segment.modality!=='bike' || metric.metric==='pace' && !['run','ski'].includes(segment.modality)) throw new ApiError(400,'Metric incompatible with modality')
      }
    } else if (item.kind === 'execution_check') {
      const blocks = exercise?.intervalBlocks
      const block = blocks?.[occurrence.block!]
      const segment = occurrence.type === 'warmup' ? exercise?.warmups?.[occurrence.segment!] :
        occurrence.type === 'interval' && block && occurrence.repeat! >= 0 && occurrence.repeat! < block.repeat
          ? block.segments[occurrence.segment!] : undefined
      if (!blocks?.length || !segment) throw new ApiError(400, 'Expected pinned interval protocol segment')
    } else if (item.kind==='mobility_check' && occurrence.type==='warmup') {
      if (!exercise.warmups?.[occurrence.segment!]) throw new ApiError(400,'Unknown warm-up')
    } else if (occurrence.type!=='exercise') throw new ApiError(400,'Expected pinned exercise')
    if (item.kind==='set_count' || item.kind==='strength_set') {
      if (!exercise?.sets) throw new ApiError(400,'Expected a strength prescription')
      const adjustment=(await tx.query<{value:{count:number}}>(`SELECT value FROM stunna.session_entries
        WHERE athlete_id=$1 AND session_id=$2 AND occurrence_id=$3 AND kind='set_count'
        ORDER BY revision DESC LIMIT 1`,[athlete,command.sessionId,occurrenceId])).rows[0]
      const count=adjustment?.value.count ?? exercise.sets
      if (item.kind==='set_count') {
        if (!strengthExercise(snapshot.kind,exercise) || Math.abs(item.count-count)!==1)
          throw new ApiError(400,'Adjust one working set at a time')
        if (item.count<count && (await tx.query(`SELECT 1 FROM stunna.session_entries
          WHERE athlete_id=$1 AND session_id=$2 AND occurrence_id=$3 AND kind='strength_set'
            AND set_ordinal>$4 LIMIT 1`,[athlete,command.sessionId,occurrenceId,item.count])).rows.length)
          throw new ApiError(409,'Cannot remove a saved set')
      } else {
        if (item.setOrdinal>count) throw new ApiError(400,'Set outside active strength prescription')
        if (item.setOrdinal>exercise.sets && item.actual.reps===null && item.actual.load===null &&
          item.actual.rpe===null && item.actual.rir===undefined) throw new ApiError(400,'Enter a result for the extra set')
      }
    }
  }
  const ordinal=item.kind==='strength_set'?item.setOrdinal:0
  const key=[item.kind,occurrenceId??'session',ordinal].join(':')
  const prior=(await tx.query<LogEntry>('SELECT * FROM stunna.session_entries WHERE athlete_id=$1 AND session_id=$2 AND item_key=$3 ORDER BY revision DESC LIMIT 1',[athlete,command.sessionId,key])).rows[0]
  if ((prior?.revision??0)!==command.expectedItemRevision) throw new ApiError(409,'Item revision conflict')
  let checks:boolean[]=[]
  if (item.kind==='mobility_check') {
    const movement=occurrence && snapshot.exercises[occurrence.exercise]
    if (snapshot.kind!=='mobility' || !movement || movement.intervalBlocks?.length)
      throw new ApiError(400,'Expected a dedicated mobility movement')
    const size=occurrence?.type==='warmup'?1:mobilityBouts(movement).length
    if (item.index>=size) throw new ApiError(400,'Unknown mobility bout')
    checks=prior && 'checks' in prior.value ? [...prior.value.checks] : Array(size).fill(false)
    if (checks.length!==size) throw new ApiError(409,'Movement changed')
    checks[item.index]=item.checked
  }
  const value:LogValue=item.kind==='mobility_check'?{checks}:item.kind==='set_count' ? {count:item.count} : 'actual' in item ? item.actual : item.kind === 'execution_check' ? { checked: item.checked } : { notes: item.notes }
  const before=item.kind==='workout_note'?{notes:session.notes}:prior?.value??null
  const id=randomUUID(), revision=(prior?.revision??0)+1, sessionRevision=session.revision+1
  await tx.query(`INSERT INTO stunna.session_entries(id,athlete_id,session_id,item_key,kind,occurrence_id,set_ordinal,revision,session_revision,value,before_value,actor_sub,source,reason)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,[id,athlete,command.sessionId,key,item.kind,occurrenceId,ordinal,revision,sessionRevision,JSON.stringify(value),before===null?null:JSON.stringify(before),actor,source,reason])
  if (item.kind==='workout_note') await tx.query('UPDATE stunna.actual_sessions SET notes=$1,revision=$2,updated_at=now() WHERE athlete_id=$3 AND id=$4',[item.notes,sessionRevision,athlete,command.sessionId])
  else await tx.query('UPDATE stunna.actual_sessions SET revision=$1,updated_at=now() WHERE athlete_id=$2 AND id=$3',[sessionRevision,athlete,command.sessionId])
  const movement=occurrence&&snapshot.exercises[occurrence.exercise]
  const normalized=movement&&'actual' in item?normalizeActual(movement.key,item.actual,movement.equipment):undefined
  return { entryId:id,itemRevision:revision,actualSessionId:command.sessionId,sessionRevision,normalized }
}
