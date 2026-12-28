import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { getGarminActivities, getGarminActivityFit } from '../garmin'
import { decodeGarminFitArchive } from '../fit-activity'
import { ApiError } from '../private-api'
import { assertTrainingAccess, type TrainingPrincipal } from './auth'
import { getTrainingDatabase } from './database'
import { historicalStatus, recoveryReceipt } from './effective-history'
import { candidatesFrom, normalizeGarminFit, origin } from './garmin-evidence'
import { assertSourceAccess, readSourceResult } from './source-evidence'
import { moveTrainingDate } from './context-models'
import type { SourceEvidence } from './source-evidence-models'

const source=z.union([z.strictObject({file:z.string().min(16).max(1398104)}),
  z.strictObject({activityId:z.number().int().positive(),date:z.iso.date()})])
const input=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('list'),date:z.iso.date()}),
  z.strictObject({action:z.literal('preview'),source}),
  z.strictObject({action:z.literal('attach'),source,session:z.uuid(),revision:z.number().int().positive(),
    confirmedHash:z.string().regex(/^[a-f0-9]{64}$/),idempotencyKey:z.uuid()}),
])
const unsupported=()=>new ApiError(422,'Choose a single yoga, stretching, Pilates or mobility FIT activity with a start time and duration.')
function localFit(encoded:string) {
  try {
    const bytes=Buffer.from(encoded,'base64')
    if(bytes.length>1048576 || bytes.toString('base64')!==encoded || bytes.toString('latin1',8,12)!=='.FIT' ||
      ![12,14].includes(bytes[0]) || bytes[0]+bytes.readUInt32LE(4)+2!==bytes.length) throw unsupported()
    return {activityId:1,...decodeGarminFitArchive(bytes,30,120,0,0,20,true)}
  } catch { throw new ApiError(422,'Invalid FIT activity. Choose an intact .fit file up to 1 MiB.') }
}
function windowFor(e:SourceEvidence) {
  const start=Date.parse(e.startUtc??'')
  const duration=Number(e.summary.find(m=>m.field==='elapsedSeconds')?.value)*1000
  if(!Number.isFinite(start)||!Number.isFinite(duration)||duration<=0||duration>86400000)throw unsupported()
  return {start,end:start+duration}
}
function matches(e:SourceEvidence,start:number,end:number) {
  const w=windowFor(e)
  const overlap=Math.min(end,w.end)-Math.max(start,w.start)
  return Math.abs(start-w.start)<=300000 && overlap>=0.75*Math.max(end-start,w.end-w.start)
}

export async function recoveryFit(principal:TrainingPrincipal,raw:unknown,database=getTrainingDatabase,
  list=getGarminActivities,download=getGarminActivityFit) {
  assertTrainingAccess(principal,'training.read')
  assertTrainingAccess(principal,'training.write')
  if(principal.source!=='browser'||process.env.STUNNA_ENABLED!=='true')throw new ApiError(403,'Browser access required')
  const parsed=input.safeParse(raw)
  if(!parsed.success) throw new ApiError(400,'Invalid recording selection')
  const cmd=parsed.data
  async function nearby(date:string){
    assertSourceAccess(principal,'training.read')
    const page=await list(20,{startDate:moveTrainingDate(date,-1),endDate:moveTrainingDate(date,1)})
    if(!page || typeof page!=='object'||!('activities' in page)||!Array.isArray(page.activities))throw new ApiError(503,'Synced recordings unavailable')
    const rows=page.activities.filter((row:{activityType?:{typeKey?:string}})=>
      ['yoga','mobility','stretching','flexibility_training','pilates','breathwork','meditation','other','fitness_equipment','training','mind_and_body'].includes(row?.activityType?.typeKey??''))
    const day=new Date(date+'T12:00Z')
    return candidatesFrom(rows,[],new Date(+day-43200000),new Date(+day+43200000),new Set())
  }
  if(cmd.action==='list'){
    return {choices:(await nearby(cmd.date)).map(c=>({
      id:c.activityId,name:c.name,start:c.startUtc,seconds:c.durationSeconds,origin:origin(c.manufacturer??null)
    }))}
  }
  const src=cmd.source
  const candidate='activityId' in src?(await nearby(src.date)).find(c=>c.activityId===src.activityId):undefined
  if('activityId' in src && !candidate)throw new ApiError(409,'Choose a recording from the nearby activity list.')
  const fit='file' in src?localFit(src.file):await download(src.activityId,30,120,0,0,20,true)
  if(!fit.available || !fit.activityFile || fit.fitSessionCount!==1 || !fit.nativeSummary?.startTimestampUtc)throw unsupported()
  const {sport,subSport}=fit.nativeSummary
  const accepted=['mobility','yoga','flexibilityTraining','pilates','stretching','meditation','breathwork']
  if(!(accepted.includes(sport??'') || (['training','fitnessEquipment','generic'].includes(sport??'') &&
    accepted.includes(subSport??''))))throw unsupported()
  const e=normalizeGarminFit(fit,'file' in src?1:src.activityId,principal.subject,new Date(),candidate?.manufacturer)
  e.modality='mobility'
  if('file' in src){
    e.provider=e.recording?.origin==='peloton_import'?'fit_upload_peloton':'fit_upload'
    e.sourceId=e.contentSha256
    e.match.confirmedActivityId=e.sourceId
  }
  const {start,end}=windowFor(e)
  if(!e.endUtc || !Number.isFinite(Date.parse(e.endUtc)) || Math.abs(Date.parse(e.endUtc)-end)>60000 || end>Date.now()+60000)throw unsupported()
  if(e.recordBounds && (Date.parse(e.recordBounds.firstUtc)<start-60000 || Date.parse(e.recordBounds.lastUtc)>end+60000))
    throw unsupported()
  const preview={provider:e.provider,id:e.sourceId,origin:e.recording?.origin,hash:e.contentSha256,
    start:e.startUtc,seconds:(end-start)/1000,sport:subSport==='generic'?sport:subSport??sport}
  if(cmd.action==='preview')return preview
  if(cmd.confirmedHash!==e.contentSha256)throw new ApiError(409,'The FIT recording changed. Review it again.')
  const actor=principal.subject
  const hash=createHash('sha256').update(JSON.stringify(['recovery-fit',cmd.session,cmd.revision,e.provider,e.sourceId,e.contentSha256])).digest('hex')
  return database().transaction(actor,async tx=>{
    const {rows:[a]}=await tx.query('SELECT id FROM stunna.athletes WHERE auth0_sub=$1 FOR UPDATE',[actor])
    if(!a)throw new ApiError(404,'Recovery unavailable')
    const {rows:[s]}=await tx.query(`SELECT a.revision,a.started_at,a.completed_at FROM stunna.actual_sessions a
      JOIN stunna.planned_sessions p ON p.id=a.planned_session_id AND p.athlete_id=a.athlete_id
      WHERE a.athlete_id=$1 AND a.id=$2 AND p.kind='mobility' AND a.status='completed'
        AND ${historicalStatus}='completed' AND ${recoveryReceipt} IS NOT NULL`,[a.id,cmd.session])
    if(!s)throw new ApiError(404,'Recovery unavailable')
    const {rows:[prior]}=await tx.query('SELECT request_hash,result FROM stunna.write_requests WHERE athlete_id=$1 AND idempotency_key=$2',[a.id,cmd.idempotencyKey])
    if(prior){
      if(prior.request_hash!==hash)throw new ApiError(409,'Request conflict')
      return prior.result
    }
    if(s.revision!==cmd.revision || !matches(e,+new Date(s.started_at),+new Date(s.completed_at)))
      throw new ApiError(409,'Check recovery start time, duration and revision. No recording attached.')
    const {rows:duplicates}=await tx.query(`SELECT 1 FROM stunna.source_links l JOIN stunna.source_evidence_revisions r
      ON r.athlete_id=l.athlete_id AND r.link_id=l.id WHERE l.athlete_id=$1 AND
      ((l.provider=$2 AND l.source_id=$3) OR r.evidence->>'contentSha256'=$4) LIMIT 1`,[a.id,e.provider,e.sourceId,e.contentSha256])
    if(duplicates.length) throw new ApiError(409,'Recording already attached. Check saved recordings.')
    const saved=(await readSourceResult(tx,a.id,cmd.session)).evidence
    if(saved.length){
      const partner=saved[0].evidence
      const origins=new Set([e.recording?.origin,partner.recording?.origin])
      if(saved.length!==1 || process.env.STUNNA_PAIRED_EVIDENCE_DISABLED==='true' ||
        !origins.has('peloton_import')||!origins.has('garmin_device')||
        !matches(partner,start,end))
        throw new ApiError(409,'Only a matching Garmin and Peloton pair can share a recovery. Check the start times and devices.')
      e.match.pairedWithEvidenceId=saved[0].id
    }
    const link=randomUUID(),id=randomUUID(),reason='Owner confirmed recovery FIT'
    await tx.query('INSERT INTO stunna.source_links(id,athlete_id,session_id,provider,source_id) VALUES($1,$2,$3,$4,$5)',[link,a.id,cmd.session,e.provider,e.sourceId])
    await tx.query(`INSERT INTO stunna.source_evidence_revisions(id,athlete_id,link_id,revision,evidence,actor_sub,source,reason)
      VALUES($1,$2,$3,1,$4,$5,'browser',$6)`,[id,a.id,link,JSON.stringify(e),actor,reason])
    await tx.query(`INSERT INTO stunna.audit_events(id,athlete_id,actor_sub,operation,entity_type,entity_id,before_revision,after_revision,reason,source)
      VALUES($1,$2,$3,'link_recovery_fit','source_evidence',$4,NULL,1,$5,'browser')`,[randomUUID(),a.id,actor,id,reason])
    const result={evidenceId:id,session:cmd.session,hash:e.contentSha256}
    await tx.query('INSERT INTO stunna.write_requests(athlete_id,idempotency_key,request_hash,result) VALUES($1,$2,$3,$4)',[a.id,cmd.idempotencyKey,hash,JSON.stringify(result)])
    return result
  })
}
