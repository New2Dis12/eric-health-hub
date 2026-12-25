import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {PGlite} from '@electric-sql/pglite'
import {generateSessionCookie} from '@auth0/nextjs-auth0/testing'
import {createTrainingService} from '../lib/training/service'
import {createMcpTrainingActuals} from '../lib/training/mcp-actuals'
import {createLoggingHandlers} from '../lib/training/logging-http'
import {requireTrainingPrincipal,type TrainingPrincipal} from '../lib/training/auth'
import type {TrainingDatabase,Queryable} from '../lib/training/database'
import type {WorkoutSession} from '../lib/training/session'
import {ApiError} from '../lib/private-api'
import {createEricHealthMcpServer} from '../lib/mcp-server'
import {WebStandardStreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
const db=new PGlite(), subject='auth0|synthetic-task2'
const principal:TrainingPrincipal={subject,source:'browser',scopes:['training.read','training.write']}
const database:TrainingDatabase={transaction:(sub,fn)=>db.transaction(async tx=>{
  await tx.exec('SET LOCAL ROLE stunna_runtime');await tx.query("SELECT set_config('stunna.subject',$1,true)",[sub]);return fn(tx as Queryable)
})}
const service=createTrainingService(database), cmd=(v:object)=>({idempotencyKey:randomUUID(),reason:'Synthetic logging test',...v})
let strength:WorkoutSession,other:WorkoutSession,intervals:WorkoutSession,athlete:string
const ex={key:'synthetic-squat',name:'Synthetic squat',sets:3,reps:5,durationSeconds:null,target:null,restSeconds:60,notes:null}
const actual={reps:0,load:{value:0,unit:'kg',basis:'added'},rpe:null,source:'user_reported'}
const reject=(code:number)=>(e:unknown)=>e instanceof ApiError&&e.status===code
const occ=(s:WorkoutSession,type='exercise')=>s.snapshot!.occurrences.find(o=>o.type===type)!.id
async function log(s:WorkoutSession,item:object,itemRevision=0){
  const state=await service.results(principal,s.id)
  return cmd({operation:'log_workout',sessionId:s.id,expectedSessionRevision:state.sessionRevision,expectedItemRevision:itemRevision,item})
}
before(async()=>{
  process.env.AUTH0_ALLOWED_SUB=subject
  for(const name of ['001_foundation','002_prescriptions','003_methodology','004_workout_overviews','005_session_start','006_session_entries','007_execution_checks','008_jit_publishing','009_source_evidence','010_paired_source_links','011_working_set_counts']) await db.exec(await readFile(new URL('../db/migrations/'+name+'.up.sql',import.meta.url),'utf8'))
  await db.exec('CREATE ROLE stunna_runtime');await db.exec(await readFile(new URL('../db/runtime-grants.sql',import.meta.url),'utf8'))
  const b=await service.write(principal,cmd({operation:'create_block',block:{title:'Synthetic',goal:'Fixture',startsOn:'2026-01-01',endsOn:'2026-01-31',source:'manual'}}))
  athlete=(await db.query<{id:string}>('SELECT id FROM stunna.athletes WHERE auth0_sub=$1',[subject])).rows[0].id
  const endurance={...ex,key:'synthetic-endurance',name:'Synthetic endurance',sets:null,reps:null,
    warmups:[{phase:'warmup',modality:'run',label:'Warm up',durationSeconds:60,targets:[],rpe:null}],
    intervalBlocks:[{repeat:2,segments:['run','row','bike'].flatMap(modality=>['work','recovery'].map(phase=>({phase,modality,label:'Synthetic segment',durationSeconds:60,targets:[],rpe:null})))}]}
  const sessions=[]
  for(const exercise of [ex,ex,endurance]){
    const p=await service.write(principal,cmd({operation:'create_planned_session',plan:{blockId:b.blockId,kind:exercise===endurance?'run':'strength',purpose:'Synthetic combined day',scheduledAt:'2026-01-02T12:00:00Z',timeZone:'UTC',source:'manual'}}))
    await db.query(`INSERT INTO stunna.prescription_revisions(athlete_id,planned_session_id,revision,title,exercises,change_reason,source) VALUES($1,$2,1,'Synthetic',$3,'Fixture','synthetic')`,[athlete,p.plannedSessionId,JSON.stringify(exercise===ex?[exercise,{...exercise,reps:9}]:[exercise])])
    const s=await service.write(principal,cmd({operation:'start_workout',plannedSessionId:p.plannedSessionId,expectedPrescriptionRevision:1,expectedSessionRevision:0}));sessions.push(s.workout!)
  }
  ;[strength,other,intervals]=sessions
})
after(()=>db.close())
test('strength entries preserve zero/null, typed loads, independent sessions and immutable prescription',async()=>{
  const snapshot=JSON.stringify(strength.snapshot)
  for(const [i,basis] of ['total','per_hand','bodyweight'].entries()) await service.write(principal,await log(strength,{kind:'strength_set',occurrenceId:occ(strength),setOrdinal:i+1,actual:{...actual,reps:i===0?0:null,load:{value:i*10,unit:i===1?'lb':'kg',basis},rpe:i===1?7:null}}))
  const read=await createTrainingService(database).results(principal,strength.id)
  assert.equal(read.prescriptionRevision,1)
  assert.deepEqual(read.exercisePrescriptions?.map(e=>[e.occurrenceId,e.position,e.exerciseKey,e.reps]),
    strength.snapshot!.occurrences.map((o,i)=>[o.id,i+1,ex.key,i===0?5:9]))
  assert.equal(read.entries.length,3);assert.equal((read.entries[0].value as typeof actual).reps,0)
  assert.equal((read.entries[1].value as typeof actual).reps,null)
  assert.equal((await service.results(principal,other.id)).entries.length,0)
  const saved=await service.workout(principal,(await db.query<{planned_session_id:string}>('SELECT planned_session_id FROM stunna.actual_sessions WHERE id=$1',[strength.id])).rows[0].planned_session_id)
  assert.equal(JSON.stringify(saved!.snapshot),snapshot)
})
test('exercise/overall notes correct and clear with prior values retained; bounded read/history',async()=>{
  const item={kind:'exercise_note',occurrenceId:occ(strength),notes:'Synthetic exercise note'}
  const first=await service.write(principal,await log(strength,item))
  await service.write(principal,await log(strength,{...item,notes:''},1))
  await service.write(principal,await log(strength,{kind:'workout_note',notes:'Synthetic overall'}))
  await service.write(principal,await log(strength,{kind:'workout_note',notes:''},1))
  const saved=await service.results(principal,strength.id),history=await service.results(principal,strength.id,true)
  assert.equal(saved.notes,'');assert.equal(saved.entries.find(e=>e.id===first.entryId),undefined)
  const corrections=history.entries.filter(e=>e.kind==='exercise_note');assert.equal(corrections.length,2)
  assert.deepEqual(corrections[1].before_value,{notes:'Synthetic exercise note'})
  assert.equal(corrections[1].actor_sub,subject);assert.equal(corrections[1].source,'browser')
  const p=await service.results(principal,strength.id,true,2);assert.equal(p.entries.length,2);assert.equal(p.nextOffset,2)
  assert.equal((await service.results(principal,strength.id,true,2,2)).entries.length,2)
})
test('strength correction retains old actuals and exact replay; changed keys/revisions conflict',async()=>{
  const item={kind:'strength_set',occurrenceId:occ(strength),setOrdinal:1,actual:{...actual,reps:4}}
  const input=await log(strength,item,1),result=await service.write(principal,input)
  assert.deepEqual(await service.write(principal,input),result)
  await assert.rejects(service.write(principal,{...input,item:{...item,actual:{...actual,reps:8}}}),reject(409))
  await assert.rejects(service.write(principal,await log(strength,item,1)),reject(409))
  const history=await service.results(principal,strength.id,true)
  const entry=history.entries.find(e=>e.id===result.entryId)!
  assert.equal((entry.before_value as typeof actual).reps,0);assert.equal((entry.value as typeof actual).reps,4)
  assert.equal((await db.query('SELECT * FROM stunna.audit_events WHERE entity_id=$1',[result.entryId])).rows.length,1)
})
test('running/rowing/cycling ordered warmup/work/recovery actuals accept correct units and explicit missing values',async()=>{
  for(const occurrence of intervals.snapshot!.occurrences.filter(o=>o.type!=='exercise')){
    const segment=occurrence.type==='warmup'?intervals.snapshot!.exercises[0].warmups![0]:intervals.snapshot!.exercises[0].intervalBlocks![0].segments[occurrence.segment!]
    const special=segment.modality==='row'?{metric:'rowing_split',value:130,unit:'sec/500m'}:segment.modality==='bike'?{metric:'cycling_cadence',value:90,unit:'rpm'}:{metric:'pace',value:330,unit:'sec/km'}
    await service.write(principal,await log(intervals,{kind:'interval',occurrenceId:occurrence.id,actual:{metrics:[{metric:'duration',value:null,unit:'s'},{metric:'distance',value:0,unit:'m'},{metric:'speed',value:2,unit:'m/s'},{metric:'power',value:100,unit:'W'},special,...(segment.modality==='row'?[{metric:'stroke_rate',value:24,unit:'spm'}]:[])],rpe:null,source:'user_reported'}}))
  }
  const read=await service.results(principal,intervals.id)
  assert.deepEqual(read.entries.map(e=>e.occurrence_id),intervals.snapshot!.occurrences.filter(o=>o.type!=='exercise').map(o=>o.id))
  assert.equal(read.entries.length,13)
})
test('invalid modality, units, bounds, cross-workout identities and extra fields reject without writes',async()=>{
  const inputs=[
    {kind:'strength_set',occurrenceId:occ(other),setOrdinal:1,actual},
    {kind:'strength_set',occurrenceId:occ(strength),setOrdinal:4,actual},
    {kind:'strength_set',occurrenceId:occ(strength),setOrdinal:1,actual:{...actual,reps:501}},
    {kind:'strength_set',occurrenceId:occ(strength),setOrdinal:1,actual:{...actual,load:{value:10,unit:'W',basis:'total'}}},
    {kind:'exercise_note',occurrenceId:randomUUID(),notes:'Synthetic'},
  ]
  for(const item of inputs) await assert.rejects(service.write(principal,await log(strength,item)),reject(400))
  for(const metrics of [[{metric:'rowing_split',value:10,unit:'sec/500m'}],[{metric:'speed',value:10,unit:'rpm'}],[{metric:'power',value:6000,unit:'W'}],[{metric:'duration',value:1,unit:'s'},{metric:'duration',value:2,unit:'s'}]]) await assert.rejects(service.write(principal,await log(intervals,{kind:'interval',occurrenceId:occ(intervals,'warmup'),actual:{metrics,rpe:null,source:'user_reported'}})),reject(400))
})
test('concurrent first entry/edit conflicts, audit failure rolls back entry/session/receipt',async()=>{
  const item={kind:'exercise_note',occurrenceId:occ(other),notes:'Synthetic race'}
  const a=await log(other,item),b=await log(other,{...item,notes:'Synthetic competitor'})
  const results=await Promise.allSettled([service.write(principal,a),service.write(principal,b)])
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1)
  const before=await service.results(principal,other.id)
  const input=await log(other,{kind:'workout_note',notes:'Synthetic rolled back'})
  await db.exec(`CREATE FUNCTION stunna.synthetic_fail_log() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic audit failure'; END $$; CREATE TRIGGER synthetic_fail_log BEFORE INSERT ON stunna.audit_events FOR EACH ROW EXECUTE FUNCTION stunna.synthetic_fail_log()`)
  try {await assert.rejects(service.write(principal,input))} finally {await db.exec('DROP TRIGGER synthetic_fail_log ON stunna.audit_events; DROP FUNCTION stunna.synthetic_fail_log()')}
  assert.deepEqual(await service.results(principal,other.id),before)
  assert.equal((await db.query('SELECT * FROM stunna.write_requests WHERE idempotency_key=$1',[input.idempotencyKey])).rows.length,0)
  await service.write(principal,input)
})
test('runtime grants, FORCE RLS, cross-owner FK and finalized writes fail closed',async()=>{
  await database.transaction('auth0|unrelated',async tx=>assert.equal((await tx.query('SELECT * FROM stunna.session_entries')).rows.length,0))
  await database.transaction('',async tx=>assert.equal((await tx.query('SELECT * FROM stunna.session_entries')).rows.length,0))
  await assert.rejects(database.transaction(subject,tx=>tx.query('DELETE FROM stunna.session_entries')))
  await assert.rejects(database.transaction(subject,tx=>tx.query("UPDATE stunna.session_entries SET reason='Changed'")))
  await assert.rejects(database.transaction(subject,tx=>tx.query('CREATE TABLE stunna.forbidden(id integer)')))
  const forced=await db.query<{relforcerowsecurity:boolean}>("SELECT relforcerowsecurity FROM pg_class WHERE oid='stunna.session_entries'::regclass");assert.equal(forced.rows[0].relforcerowsecurity,true)
  await assert.rejects(service.results({...principal,subject:'auth0|wrong'},strength.id),reject(403))
  await assert.rejects(service.results({...principal,scopes:['training.write']},strength.id),reject(403))
  await assert.rejects(service.write({...principal,scopes:['training.read']},await log(strength,{kind:'workout_note',notes:''})),reject(403))
  await db.query("UPDATE stunna.actual_sessions SET status='completed',completed_at=started_at WHERE id=$1",[other.id])
  await assert.rejects(service.write(principal,await log(other,{kind:'workout_note',notes:''},1)),reject(409))
})
test('logging HTTP: encrypted cookie saves/reads, CSRF/bearer/anonymous/flag/bounds fail safely',async()=>{
  const origin='https://task2.invalid'
  Object.assign(process.env,{AUTH0_DOMAIN:'tenant.invalid',AUTH0_CLIENT_ID:'synthetic',AUTH0_CLIENT_SECRET:'synthetic',AUTH0_SECRET:'2a'.repeat(32),APP_BASE_URL:origin})
  const cookie='__session='+await generateSessionCookie({user:{sub:subject},tokenSet:{accessToken:'synthetic',expiresAt:Math.floor(Date.now()/1000)+3600},internal:{sid:'synthetic',createdAt:Math.floor(Date.now()/1000)}},{secret:process.env.AUTH0_SECRET!})
  const handlers=createLoggingHandlers({enabled:()=>true,principal:requireTrainingPrincipal,service:()=>service})
  const input=await log(strength,{kind:'workout_note',notes:'Synthetic HTTP'},2)
  const post=(extra:Record<string,string>,body=JSON.stringify(input))=>handlers.POST(new Request(origin+'/api/training/results',{method:'POST',headers:{'content-type':'application/json',cookie,...extra},body}))
  assert.equal((await post({origin})).status,200)
  assert.equal((await post({origin})).status,200)
  const read=await handlers.GET(new Request(origin+'/api/training/results?session='+strength.id,{headers:{cookie}}))
  assert.equal(read.status,200);assert.equal((await read.json()).notes,'Synthetic HTTP');assert.match(read.headers.get('cache-control')!,/no-store/)
  assert.equal((await post({origin:'null'})).status,403)
  assert.equal((await post({origin,authorization:'Bearer invalid'})).status,401)
  assert.equal((await post({origin},'x'.repeat(17000))).status,413)
  assert.equal((await post({origin},'{')).status,400)
  assert.equal((await handlers.GET(new Request(origin+'/api/training/results?session='+strength.id))).status,401)
  const progress = await log(intervals,{kind:'execution_check',occurrenceId:intervals.snapshot!.occurrences.at(-1)!.id,checked:true})
  assert.equal((await post({origin:'null'},JSON.stringify(progress))).status,403)
  assert.equal((await post({origin,authorization:'Bearer invalid'},JSON.stringify(progress))).status,401)
  assert.equal((await post({origin},JSON.stringify(progress))).status,200)
  const progressRead=await handlers.GET(new Request(origin+'/api/training/results?session='+intervals.id,{headers:{cookie}}))
  assert.deepEqual((await progressRead.json()).entries.find((entry: {kind:string})=>entry.kind==='execution_check').value,{checked:true})
  const disabled=createLoggingHandlers({enabled:()=>false,principal:requireTrainingPrincipal,service:()=>service})
  assert.equal((await disabled.GET(new Request(origin))).status,404)
})

test('source-only DB constraints reject malformed results/cross-session FKs; null loads and scope guards persist',async()=>{
  const item={kind:'strength_set',occurrenceId:occ(strength),setOrdinal:2,actual:{reps:null,load:null,rpe:null,source:'user_reported'}}
  await service.write(principal,await log(strength,item,1))
  assert.deepEqual((await service.results(principal,strength.id)).entries.find(e=>e.kind==='strength_set'&&e.set_ordinal===2)!.value,item.actual)
  await assert.rejects(service.write({...principal,subject:'auth0|unrelated'},await log(strength,{kind:'workout_note',notes:''},3)),reject(403))
  await assert.rejects(service.results(principal,strength.id,false,101),reject(400))
  const insert=(athleteId:string,sessionId:string,occurrence:string,value:object)=>database.transaction(subject,tx=>tx.query(`INSERT INTO stunna.session_entries(id,athlete_id,session_id,item_key,kind,occurrence_id,set_ordinal,revision,session_revision,value,actor_sub,source,reason) VALUES($1,$2,$3,$4,'strength_set',$5,1,50,999,$6,$7,'browser','Synthetic SQL rejection')`,[randomUUID(),athleteId,sessionId,'strength_set:'+occurrence+':1',occurrence,JSON.stringify(value),subject]))
  await assert.rejects(insert(athlete,strength.id,occ(strength),{...actual,load:{value:5,unit:'W',basis:'total'}}))
  await assert.rejects(insert(randomUUID(),strength.id,occ(strength),actual))
  await assert.rejects(insert(athlete,strength.id,occ(intervals),actual))
  const fk=(await db.query<{count:number}>("SELECT count(*)::int AS count FROM pg_constraint WHERE conrelid='stunna.session_entries'::regclass AND contype='f' AND array_length(conkey,1)=2")).rows[0]
  assert.equal(fk.count,1)
})

test('pinned strength with unspecified prescribed reps accepts explicitly confirmed null or user-entered reps',async()=>{
  const block=await service.write(principal,cmd({operation:'create_block',block:{title:'Synthetic missing-reps fixture',goal:'Fixture',startsOn:'2026-01-01',endsOn:'2026-01-31',source:'manual'}}))
  const plan=await service.write(principal,cmd({operation:'create_planned_session',plan:{blockId:block.blockId,kind:'strength',purpose:'Synthetic',scheduledAt:'2026-01-02T12:00:00Z',timeZone:'UTC',source:'manual'}}))
  await db.query(`INSERT INTO stunna.prescription_revisions(athlete_id,planned_session_id,revision,title,exercises,change_reason,source) VALUES($1,$2,1,'Synthetic',$3,'Fixture','synthetic')`,[athlete,plan.plannedSessionId,JSON.stringify([{...ex,reps:null}])])
  const saved=await service.write(principal,cmd({operation:'start_workout',plannedSessionId:plan.plannedSessionId,expectedPrescriptionRevision:1,expectedSessionRevision:0}))
  await service.write(principal,await log(saved.workout!,{kind:'strength_set',occurrenceId:occ(saved.workout!),setOrdinal:1,actual:{reps:null,load:null,rpe:null,source:'user_reported'}}))
  const value=(await service.results(principal,saved.workout!.id)).entries[0].value
  assert.ok('reps' in value);assert.equal(value.reps,null)
})

test('execution checks are reversible, append-only, and separate from interval actuals and notes', async () => {
  const before = await service.results(principal, intervals.id)
  const repeats = intervals.snapshot!.occurrences.filter(o => o.type === 'interval' && o.segment === 0)
  assert.equal(repeats.length, 2)
  const item = { kind: 'execution_check', occurrenceId: repeats[0].id, checked: true }
  const input = await log(intervals, item)
  const result = await service.write(principal, input)
  assert.deepEqual(await service.write(principal, input), result)
  await assert.rejects(service.write(principal, {...input, item:{...item,checked:false}}), reject(409))
  await service.write(principal, await log(intervals, {...item,occurrenceId:repeats[1].id}))
  await service.write(principal, await log(intervals, {...item,occurrenceId:occ(intervals,'warmup')}))
  await service.write(principal, await log(intervals, {...item,checked:false}, 1))
  const resumed = await createTrainingService(database).results(principal, intervals.id)
  assert.deepEqual(resumed.entries.filter(e=>e.kind==='interval'), before.entries.filter(e=>e.kind==='interval'))
  assert.equal(resumed.notes, before.notes)
  assert.deepEqual(resumed.entries.find(e=>e.kind===item.kind&&e.occurrence_id===item.occurrenceId)?.value, {checked:false})
  const history = (await service.results(principal, intervals.id, true)).entries.filter(e=>e.kind===item.kind&&e.occurrence_id===item.occurrenceId)
  assert.deepEqual(history.map(e=>[e.value,e.before_value]), [[{checked:true},null],[{checked:false},{checked:true}]])
  assert.deepEqual((await db.query<{prescription_snapshot:unknown}>('SELECT prescription_snapshot FROM stunna.actual_sessions WHERE id=$1',[intervals.id])).rows[0].prescription_snapshot, intervals.snapshot)
  assert.equal((await db.query('SELECT * FROM stunna.audit_events WHERE entity_id=$1',[result.entryId])).rows.length, 1)
  const down = await readFile(new URL('../db/migrations/007_execution_checks.down.sql',import.meta.url),'utf8')
  await assert.rejects(db.transaction(tx=>tx.exec(down)))
})

test('execution checks reject malformed, stale, unauthorized, and nonsegment writes', async () => {
  const item = { kind:'execution_check', occurrenceId:occ(intervals,'warmup'), checked:false }
  for (const invalid of [{...item,checked:'false'}, {...item,actual:{}}, {...item,occurrenceId:occ(intervals)}])
    await assert.rejects(service.write(principal, await log(intervals,invalid,1)),reject(400))
  await assert.rejects(service.write(principal, await log(strength,item)),reject(400))
  const input = await log(intervals,item,1)
  await assert.rejects(service.write({...principal,scopes:['training.read']},input),reject(403))
  await assert.rejects(service.write({...principal,subject:'auth0|unrelated'},input),reject(403))
  const note = await log(intervals,{kind:'exercise_note',occurrenceId:occ(intervals),notes:'Synthetic independent note'})
  await service.write(principal,note)
  await assert.rejects(service.write(principal,input),reject(409))
  const insert = (occurrenceId:string,value:object) => database.transaction(subject,tx=>tx.query(
    `INSERT INTO stunna.session_entries(id,athlete_id,session_id,item_key,kind,occurrence_id,set_ordinal,revision,session_revision,value,actor_sub,source,reason)
      VALUES($1,$2,$3,$4,'execution_check',$5,0,99,999,$6,$7,'browser','Synthetic check rejection')`,
    [randomUUID(),athlete,intervals.id,'execution_check:'+occurrenceId+':0',occurrenceId,JSON.stringify(value),subject]))
  await assert.rejects(insert(item.occurrenceId,{checked:true,metrics:[]}))
  await assert.rejects(insert(occ(intervals),{checked:true}))
  await db.query("UPDATE stunna.actual_sessions SET status='completed',completed_at=started_at WHERE id=$1",[intervals.id])
  await assert.rejects(service.write(principal,await log(intervals,item,1)),reject(409))
})

test('MCP actuals adapters share durable browser service with bounded history, revisions, notes and isolation',async()=>{
  const {createMcpTrainingActuals}=await import('../lib/training/mcp-actuals')
  const adapter=createMcpTrainingActuals(()=>service)
  process.env.STUNNA_ENABLED='true'
  const browser=await log(strength,{kind:'exercise_note',occurrenceId:occ(strength),notes:'Synthetic browser-to-MCP note'},
    (await service.results(principal,strength.id)).entries.filter(e=>e.kind==='exercise_note').at(-1)?.revision??0)
  await service.write(principal,browser)
  const api={...principal,source:'api' as const}
  const page=await adapter.read(api,{sessionId:strength.id,history:true,limit:50,offset:0})
  assert.ok(page.entries.some(e=>e.kind==='exercise_note'&&e.value&&'notes' in e.value&&e.value.notes==='Synthetic browser-to-MCP note'))
  assert.ok(page.entries.some(e=>e.kind==='strength_set'&&e.value&&'load' in e.value&&e.value.load?.basis==='per_hand'))
  assert.equal(page.sessionId,strength.id)
  const bounded=await adapter.read(api,{sessionId:strength.id,history:true,limit:1,offset:0})
  assert.equal(bounded.entries.length,1)
  assert.equal((await adapter.read(api,{sessionId:other.id,history:false,limit:50,offset:0})).sessionId,other.id)
  await assert.rejects(adapter.read({...api,scopes:['training.write']},{sessionId:strength.id,history:false,limit:25,offset:0}),reject(403))
  await assert.rejects(adapter.read({...api,subject:'auth0|synthetic-wrong'},{sessionId:strength.id,history:false,limit:25,offset:0}),reject(403))
  await assert.rejects(adapter.read(api,{sessionId:strength.id,history:false,limit:101,offset:0}))
})
test('MCP corrections share browser audit and idempotency with stale-revision and scope guards',async()=>{
  const {createMcpTrainingActuals}=await import('../lib/training/mcp-actuals')
  const adapter=createMcpTrainingActuals(()=>service)
  process.env.STUNNA_ENABLED='true'
  const api={...principal,source:'api' as const}
  const state=await service.results(principal,strength.id)
  const existing=state.entries.find(e=>e.kind==='strength_set'&&e.set_ordinal===2)!
  const item={kind:'strength_set' as const,occurrenceId:occ(strength),setOrdinal:2,actual:{reps:8,load:{value:35,unit:'lb' as const,basis:'per_hand' as const},rpe:7,source:'user_reported' as const}}
  const command={idempotencyKey:randomUUID(),reason:'Synthetic MCP correction',sessionId:strength.id,expectedSessionRevision:state.sessionRevision,expectedItemRevision:existing.revision,item}
  const receipt=await adapter.write(api,command)
  assert.deepEqual(await adapter.write(api,command),receipt)
  const browser=await service.results(principal,strength.id,true,100,0)
  const saved=browser.entries.find(e=>e.id===receipt.entryId)!
  assert.equal((saved.value as typeof item.actual).reps,8)
  assert.deepEqual(saved.before_value,existing.value)
  assert.equal(saved.source,'api')
  assert.equal(saved.session_revision,receipt.sessionRevision)
  assert.equal((await db.query('SELECT * FROM stunna.audit_events WHERE entity_id=$1',[receipt.entryId])).rows.length,1)
  await assert.rejects(adapter.write(api,{...command,idempotencyKey:randomUUID()}),reject(409))
  await assert.rejects(adapter.write({...api,scopes:['training.read']},{...command,idempotencyKey:randomUUID()}),reject(403))
  await assert.rejects(adapter.write({...api,subject:'auth0|synthetic-wrong'},{...command,idempotencyKey:randomUUID()}),reject(403))
  const notes=await service.results(principal,strength.id)
  const noteCommand={idempotencyKey:randomUUID(),reason:'Synthetic MCP note correction',sessionId:strength.id,expectedSessionRevision:notes.sessionRevision,expectedItemRevision:notes.notesRevision,item:{kind:'workout_note' as const,notes:'Synthetic MCP overall'}}
  await adapter.write(api,noteCommand)
  assert.equal((await service.results(principal,strength.id)).notes,'Synthetic MCP overall')
})

test('synthetic HTTP browser save to authenticated MCP tools/call and MCP correction to browser reload', async t => {
  const {createMcpTrainingActuals}=await import('../lib/training/mcp-actuals')
  const adapter=createMcpTrainingActuals(()=>service)
  const readAdapter = t.mock.method(adapter, 'read')
  process.env.STUNNA_ENABLED='true'
  const origin='https://task4.invalid'
  Object.assign(process.env,{AUTH0_DOMAIN:'tenant.invalid',AUTH0_CLIENT_ID:'synthetic',AUTH0_CLIENT_SECRET:'synthetic',AUTH0_SECRET:'2a'.repeat(32),APP_BASE_URL:origin})
  const cookie='__session='+await generateSessionCookie({user:{sub:subject},tokenSet:{accessToken:'synthetic',expiresAt:Math.floor(Date.now()/1000)+3600},internal:{sid:'synthetic',createdAt:Math.floor(Date.now()/1000)}},{secret:process.env.AUTH0_SECRET!})
  const handlers=createLoggingHandlers({enabled:()=>true,principal:requireTrainingPrincipal,service:()=>service})
  const plannedSessionId=(await db.query<{planned_session_id:string}>('SELECT planned_session_id FROM stunna.actual_sessions WHERE id=$1',[strength.id])).rows[0].planned_session_id
  const httpSave=await log(strength,{kind:'workout_note',notes:'Synthetic transport browser note'},(await service.results(principal,strength.id)).notesRevision)
  const post=await handlers.POST(new Request(origin+'/api/training/results',{method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify(httpSave)}))
  assert.equal(post.status,200)
  const api={...principal,source:'api' as const}
  const call=async (name:string,args:object,scopes:TrainingPrincipal['scopes']=['training.read','training.write'],sub=subject)=>{
    const server=createEricHealthMcpServer(false,{canReadOura:false,trainingPrincipal:{...api,scopes,subject:sub},actualsAdapter:adapter})
    const transport=new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true})
    try {
      await server.connect(transport)
      const response=await transport.handleRequest(new Request(origin+'/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}))
      assert.equal(response.status,200)
      const payload=await response.json()
      if (payload.error) return {isError:true,content:[{type:'text',text:'Tool unavailable'}]}
      return payload.result as {isError?:boolean;structuredContent?:Record<string,unknown>;content:{type:string;text:string}[]}
    } finally {await transport.close();await server.close()}
  }
  const read=await call('get_saved_workout_results',{plannedSessionId,history:true,limit:50,offset:0},['training.read'])
  assert.equal(read.isError,undefined)
  assert.equal(read.structuredContent?.sessionId,strength.id)
  assert.equal(read.structuredContent?.notes,'Synthetic transport browser note')
  const current=await service.results(principal,strength.id)
  const existing=current.entries.find(e=>e.kind==='strength_set'&&e.set_ordinal===1)!
  const command={idempotencyKey:randomUUID(),reason:'Synthetic transport correction',sessionId:strength.id,expectedSessionRevision:current.sessionRevision,expectedItemRevision:existing.revision,
    item:{kind:'strength_set',occurrenceId:occ(strength),setOrdinal:1,actual:{reps:9,load:{value:25,unit:'lb',basis:'per_hand'},rpe:8,source:'user_reported'}}}
  const write=await call('correct_saved_strength_result',command)
  assert.equal(write.isError,undefined)
  const retry=await call('correct_saved_strength_result',command)
  assert.deepEqual(retry.structuredContent,write.structuredContent)
  const browser=await handlers.GET(new Request(origin+'/api/training/results?session='+strength.id+'&history=true&limit=100',{headers:{cookie}}))
  assert.equal(browser.status,200)
  const saved=await browser.json() as {entries:Array<{id:string,value:{reps:number|null}}>}
  assert.equal(saved.entries.find((e:{id:string})=>e.id===write.structuredContent?.entryId)?.value.reps,9)
  assert.equal((await db.query<{n:number}>('SELECT count(*)::int AS n FROM stunna.audit_events WHERE entity_id=$1',[write.structuredContent?.entryId])).rows[0].n,1)
  const conflict=await call('correct_saved_strength_result',{...command,idempotencyKey:randomUUID()})
  assert.equal(conflict.isError,true)
  assert.equal(conflict.structuredContent?.errorCode,'REVISION_CONFLICT')
  const deniedWrite=await call('correct_saved_strength_result',{...command,idempotencyKey:randomUUID()},['training.read'])
  assert.equal(deniedWrite.isError,true)
  const readCalls = readAdapter.mock.callCount()
  const deniedRead=await call('get_saved_workout_results',{plannedSessionId},['training.write'])
  assert.equal(deniedRead.isError,true)
  assert.equal((await call('get_saved_workout_results',{plannedSessionId},[])).isError,true)
  assert.equal(readAdapter.mock.callCount(),readCalls)
  const wrong=await call('get_saved_workout_results',{plannedSessionId},['training.read'],'auth0|wrong')
  assert.equal(wrong.isError,true)
  const otherRead=await call('get_saved_workout_results',{sessionId:other.id},['training.read'])
  assert.equal(otherRead.structuredContent?.sessionId,other.id)
  assert.equal((await call('get_saved_workout_results',{sessionId:strength.id,plannedSessionId},['training.read'])).isError,true)
  assert.equal((await call('get_saved_workout_results',{plannedSessionId,limit:51},['training.read'])).isError,true)
})

test('mapping pages preserve the bounded entry page and its cursor near the MCP size limit',async()=>{
  const saved=await service.results(principal,strength.id)
  const movement=saved.exercisePrescriptions![0]
  const exercisePrescriptions=Array.from({length:24},(_,i)=>({...movement,occurrenceId:randomUUID(),position:i+1,
    notes:'界'.repeat(400),equipment:'界'.repeat(400),comparisonContext:'界'.repeat(400)}))
  const entries=Array.from({length:20},(_,i)=>({...saved.entries[0],kind:'exercise_note' as const,revision:i+1,
    value:{notes:'n'.repeat(3600)}}))
  const mcp=createMcpTrainingActuals(()=>({...service,results:async()=>({...saved,entries,nextOffset:20,exercisePrescriptions})}))
  const seen:string[]=[]
  let prescriptionOffset=0
  do {
    const page=await mcp.read(principal,{sessionId:strength.id,limit:20,offset:0,history:true,prescriptionOffset})
    assert.ok(Buffer.byteLength(JSON.stringify(page))<=128*1024)
    assert.deepEqual(page.entries,entries);assert.equal(page.nextOffset,20)
    seen.push(...page.exercisePrescriptions!.map(e=>e.occurrenceId))
    if (!('nextPrescriptionOffset' in page) || typeof page.nextPrescriptionOffset!=='number') break
    assert.ok(page.nextPrescriptionOffset>prescriptionOffset)
    prescriptionOffset=page.nextPrescriptionOffset
  } while (seen.length<24)
  assert.deepEqual(seen,exercisePrescriptions.map(e=>e.occurrenceId))
})

test('adjusted working sets are session-scoped, contiguous, revisioned and distinct from performed volume',async()=>{
  process.env.STUNNA_ENABLED='true'
  const block=await service.write(principal,cmd({operation:'create_block',block:{title:'Adjustment fixture',goal:'Test',startsOn:'2026-01-01',endsOn:'2026-01-31',source:'manual'}}))
  const plan=await service.write(principal,cmd({operation:'create_planned_session',plan:{blockId:block.blockId,kind:'strength',purpose:'Synthetic',scheduledAt:'2026-01-02T12:00:00Z',timeZone:'UTC',source:'manual'}}))
  const exercises=['adjust-a','adjust-b'].map(key=>({...ex,key,sets:3,reps:10}))
  await db.query(`INSERT INTO stunna.prescription_revisions(athlete_id,planned_session_id,revision,title,exercises,change_reason,source) VALUES($1,$2,1,'Synthetic',$3,'Fixture','synthetic')`,[athlete,plan.plannedSessionId,JSON.stringify(exercises)])
  const s=(await service.write(principal,cmd({operation:'start_workout',plannedSessionId:plan.plannedSessionId,expectedPrescriptionRevision:1,expectedSessionRevision:0}))).workout!
  const [a,b]=s.snapshot!.occurrences.map(o=>o.id)
  const change=(occurrenceId:string,count:number,rev=0)=>log(s,{kind:'set_count',occurrenceId,count},rev)
  const perform=(occurrenceId:string,setOrdinal:number)=>log(s,{kind:'strength_set',occurrenceId,setOrdinal,actual:{...actual,reps:10}})
  const write=(input:object)=>service.write(principal,input)
  for(const count of [0,1,3,5,51,2.5]) await assert.rejects(write(await change(a,count)),reject(400))
  await assert.rejects(write(await change(occ(other),2)),reject(400))
  const minus=await change(a,2), plus=await change(b,4)
  await assert.rejects(service.write({...principal,subject:'auth0|other-owner'},minus),reject(403))
  const concurrent=await Promise.allSettled([write(minus),write(plus)])
  assert.equal(concurrent.filter(v=>v.status==='fulfilled').length,1)
  const failed=concurrent.find(v=>v.status==='rejected')
  assert.ok(failed && reject(409)(failed.reason))
  if(concurrent[0].status==='rejected') await write(await change(a,2))
  else await write(await change(b,4))
  const replay=concurrent[0].status==='fulfilled'?minus:plus
  const rev=(await service.results(principal,s.id)).sessionRevision
  await write(replay)
  assert.equal((await service.results(principal,s.id)).sessionRevision,rev)
  await assert.rejects(write(await change(a,3)),reject(409))
  await assert.rejects(write(await perform(a,3)),reject(400))
  await assert.rejects(write(await perform(b,5)),reject(400))
  await assert.rejects(write(await log(s,{kind:"strength_set",occurrenceId:b,setOrdinal:4,actual:{...actual,reps:null,load:null}})),reject(400))
  await write(await change(a,3,1))
  await write(await change(a,2,2))
  for(const [id,n] of [[a,2],[b,4]] as const) {
    for(let i=1;i<=n;i++) await write(await perform(id,i))
    await assert.rejects(write(await change(id,n-1,id===a?3:1)),reject(409))
  }
  const current=await service.results(principal,s.id)
  assert.equal(current.entries.length,8)
  assert.equal((await service.results(principal,s.id,true)).entries.length,10)
  await write(cmd({operation:'complete_workout',sessionId:s.id,sessionRpe:6,expectedSessionRevision:current.sessionRevision}))
  await assert.rejects(write(await change(b,5,1)),reject(409))
  const read=createMcpTrainingActuals(()=>service)
  const page=await read.read({...principal,source:'api'},{sessionId:s.id,history:false,limit:1,offset:0})
  assert.deepEqual(page.exercisePrescriptions?.map(m=>[m.sets,m.adjustedSets,m.loggedOrdinals]),[[3,2,[1,2]],[3,4,[1,2,3,4]]])
  const {createTrainingHistoryReader}=await import('../lib/training/history')
  const history=createTrainingHistoryReader(()=>database)
  for(const [exerciseKey,count] of [['adjust-a',2],['adjust-b',4]] as const){
    const results=await history(principal,{exerciseKey})
    assert.equal(results.records.filter(r=>r.category==='strength_set').length,count)
  }
  await assert.rejects(db.transaction(async tx=>{await tx.exec(await readFile(new URL('../db/migrations/011_working_set_counts.down.sql',import.meta.url),'utf8'))}))
})
