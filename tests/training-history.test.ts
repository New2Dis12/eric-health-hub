import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { PGlite } from '@electric-sql/pglite'
import { createTrainingService } from '../lib/training/service'
import { createMcpTrainingActuals } from '../lib/training/mcp-actuals'
import { createTrainingHistoryReader } from '../lib/training/history'
import { createEricHealthMcpServer } from '../lib/mcp-server'
import type { TrainingDatabase, Queryable } from '../lib/training/database'
import type { TrainingPrincipal } from '../lib/training/auth'
import { ApiError } from '../lib/private-api'

const db = new PGlite()
const owner = 'auth0|issue59-synthetic-owner'
const other = 'auth0|issue59-synthetic-other'
const principal: TrainingPrincipal = { subject: owner, source: 'api', scopes: ['training.read'] }
const database: TrainingDatabase = {
  transaction: (subject, work) => db.transaction(async tx => {
    await tx.exec('SET LOCAL ROLE stunna_runtime')
    await tx.query("SELECT set_config('stunna.subject',$1,true)", [subject])
    return work(tx as Queryable)
  }),
}
const read = createTrainingHistoryReader(() => database)
const fixture = (name: string) => readFile(new URL('../db/migrations/' + name + '.up.sql', import.meta.url), 'utf8')
const reject = (n: number) => (error: unknown) => error instanceof ApiError && error.status === n

before(async () => {
  process.env.STUNNA_ENABLED = 'true'
  process.env.AUTH0_ALLOWED_SUB = owner
  for (const n of ['001_foundation', '002_prescriptions', '003_methodology', '004_workout_overviews', '005_session_start', '006_session_entries', '007_execution_checks', '008_jit_publishing']) {
    await db.exec(await fixture(n))
  }
  await db.exec('CREATE ROLE stunna_runtime')
  await db.exec(await readFile(new URL('../db/runtime-grants.sql', import.meta.url), 'utf8'))
  const athlete = randomUUID(), outsider = randomUUID(), block = randomUUID(), plan = randomUUID()
  await db.query("INSERT INTO stunna.athletes(id,auth0_sub,time_zone) VALUES($1,$2,'America/Chicago'),($3,$4,'America/Chicago')", [athlete,owner,outsider,other])
  await db.query("INSERT INTO stunna.training_blocks(id,athlete_id,title,goal,starts_on,ends_on,source) VALUES($1,$2,'Synthetic fall block','Return to consistent training','2026-09-01','2026-12-01','manual')",[block,athlete])
  await db.query("INSERT INTO stunna.block_context_revisions(athlete_id,block_id,revision,context,change_reason,approved_at) VALUES($1,$2,1,$3,'Synthetic methodology',now())",[
    athlete,block,JSON.stringify({weeklyStructure:[],progressionRules:['Build consistency'],sourceReferences:['synthetic']}),
  ])
  const workoutGroup = 'history:traininglog:2026-10-06-run:noon'
  const bench = (id:string,athleteId:string,key:string,when:string,performance:unknown,sourceReference:string) =>
    db.query("INSERT INTO stunna.exercise_benchmarks(id,athlete_id,exercise_key,performed_at,performance,source,verification_status,comparison_context,source_reference) VALUES($1,$2,$3,$4,$5,'reviewed_import','verified','Indoor training',$6)",[
      id,athleteId,key,when,JSON.stringify(performance),sourceReference,
    ])
  await bench(randomUUID(),athlete,'treadmill-run','2026-10-06T17:00:00Z',{sets:1,reps:null,durationSeconds:1800,target:null,targets:[{metric:'distance',unit:'km',range:{min:5,max:5}}]},workoutGroup)
  await bench(randomUUID(),athlete,'goblet-squat','2026-10-06T17:00:00Z',{sets:3,reps:8,durationSeconds:null,target:{value:35,unit:'lb'}},'history:traininglog:2026-10-06-strength:noon')
  await bench(randomUUID(),athlete,'cycling-cadence','2026-10-12T17:00:00Z',{sets:1,reps:null,durationSeconds:900,target:null},'history:traininglog:2026-10-12-bike:noon')
  await bench(randomUUID(),outsider,'deadlift','2026-10-06T17:00:00Z',{sets:2,reps:5,durationSeconds:null,target:{value:300,unit:'lb'}},'history:other-athlete:private:noon')
  await db.query("INSERT INTO stunna.body_measurements(id,athlete_id,kind,value,unit,measured_at,time_zone,source) VALUES($1,$2,'weight',190,'lb','2026-10-01T17:00:00Z','America/Chicago','api')",[randomUUID(),athlete])
  await db.query("INSERT INTO stunna.body_measurements(id,athlete_id,kind,value,unit,measured_at,time_zone,source) VALUES($1,$2,'weight',188,'lb','2026-10-15T17:00:00Z','America/Chicago','api')",[randomUUID(),athlete])
  await db.query("INSERT INTO stunna.body_measurements(id,athlete_id,kind,value,unit,measured_at,time_zone,source) VALUES($1,$2,'waist',35,'in','2026-10-15T17:00:00Z','America/Chicago','api')",[randomUUID(),athlete])
  await db.query("INSERT INTO stunna.planned_sessions(id,athlete_id,block_id,planned_on,time_zone,kind,purpose,source) VALUES($1,$2,$3,'2026-10-18','America/Chicago','strength','Synthetic live workout','manual')",[plan,athlete,block])
  await db.query("INSERT INTO stunna.actual_sessions(id,athlete_id,planned_session_id,started_at,completed_at,status,notes,rpe,source) VALUES($1,$2,$3,'2026-10-18T13:00:00Z','2026-10-18T14:00:00Z','completed','Synthetic completed training',7,'manual')",[
    randomUUID(),athlete,plan,
  ])
})
after(() => db.close())

test('historical benchmark search finds two independent same-day workouts, and noon precision', async () => {
  const page = await read(principal,{fromDate:'2026-10-06',toDate:'2026-10-06',category:'workouts'})
  assert.equal(page.records.length,2)
  assert.deepEqual(page.records.map(x=>x.label).sort(),['goblet-squat','treadmill-run'])
  assert.equal(new Set(page.records.map(x=>x.sourceReference)).size,2)
  assert.ok(page.records.every(x=>x.date==='2026-10-06' && x.timePrecision==='standardized_noon'))
  assert.ok(!page.records.some(x=>JSON.stringify(x).includes('deadlift')))
})

test('exercise name and metric substrings are searchable without a saved session UUID', async () => {
  const run = await read(principal,{query:'distance',category:'benchmarks'})
  assert.equal(run.records.length,1)
  assert.equal(run.records[0].label,'treadmill-run')
  assert.equal(((run.records[0].details.performance as {targets:{metric:string}[]}).targets[0]).metric,'distance')
  const squat = await read(principal,{query:'goblet',category:'all'})
  assert.equal(squat.records.length,1)
})

test('weight and waist trend are paginated, correctly dated and never mixed with private athlete', async () => {
  const page = await read(principal,{category:'measurements',query:'weight',limit:1})
  assert.equal(page.records.length,1); assert.equal(page.hasMore,true)
  assert.equal(page.records[0].date,'2026-10-15')
  assert.equal(page.records[0].details.value,188)
  const second = await read(principal,{category:'measurements',query:'weight',limit:1,offset:1})
  assert.equal(second.hasMore,false)
  assert.equal(second.records[0].details.value,190)
})

test('block context and existing live session are discoverable without altering either', async () => {
  const context = await read(principal,{category:'blocks',query:'consistency'})
  assert.equal(context.records.length,1)
  assert.deepEqual((context.records[0].details.methodology as {progressionRules:string[]}).progressionRules,['Build consistency'])
  const completed = await read(principal,{category:'workouts',fromDate:'2026-10-18',toDate:'2026-10-18'})
  assert.equal(completed.records.length,1)
  assert.equal(completed.records[0].details.status,'completed')
  assert.equal(completed.records[0].details.resultsTool,'get_saved_workout_results')
})

test('input validation and existing scoped authorization reject inappropriate queries', async () => {
  await assert.rejects(read(principal,{fromDate:'2026-12-01',toDate:'2026-09-01'}),reject(400))
  await assert.rejects(read(principal,{limit:10000}),reject(400))
  await assert.rejects(read({...principal,scopes:[]},{}),reject(403))
  await assert.rejects(read({...principal,subject:other},{}),reject(403))
  const empty = await read(principal,{fromDate:'2026-11-01',toDate:'2026-11-01'})
  assert.equal(empty.records.length,1) // the block interval overlaps the requested date
})

test('read-only runtime RLS separates both valid athlete identities', async () => {
  const saved=process.env.AUTH0_ALLOWED_SUB
  process.env.AUTH0_ALLOWED_SUB=other
  try {
    const outside=await read({...principal,subject:other},{category:'benchmarks'})
    assert.equal(outside.records.length,1)
    assert.equal(outside.records[0].label,'deadlift')
    assert.ok(outside.records.every(x=>!JSON.stringify(x).includes('goblet-squat')))
  } finally {
    process.env.AUTH0_ALLOWED_SUB=saved
  }
})

test('tied noon timestamps page through every benchmark exactly once', async () => {
  const { rows: ownerRows } = await db.query<{id:string}>('SELECT id FROM stunna.athletes WHERE auth0_sub=$1',[owner])
  for (let n=1;n<=3;n++) {
    const id='00000000-0000-4000-8000-'+String(n).padStart(12,'0')
    await db.query(
      "INSERT INTO stunna.exercise_benchmarks(id,athlete_id,exercise_key,performed_at,performance,source,verification_status,comparison_context,source_reference) VALUES ($1,$2,'tie-benchmark','2026-10-15T17:00:00Z',$3,'synthetic','verified','Tied synthetic noon','test:tie:noon')",
      [id,ownerRows[0].id,JSON.stringify({sets:1,reps:n,durationSeconds:null,target:null})],
    )
  }
  const pageIds:string[]=[]
  for (let offset=0;offset<3;offset++) {
    const page=await read(principal,{category:'benchmarks',query:'tie-benchmark',fromDate:'2026-10-15',toDate:'2026-10-15',limit:1,offset})
    assert.equal(page.records.length,1)
    pageIds.push(page.records[0].id)
  }
  assert.deepEqual(pageIds,[1,2,3].map(n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')))
  assert.equal(new Set(pageIds).size,3)
  const last=await read(principal,{category:'benchmarks',query:'tie-benchmark',fromDate:'2026-10-15',toDate:'2026-10-15',limit:1,offset:3})
  assert.equal(last.records.length,0)
})

test('measurement date filters use record timezone rather than current Chicago setting', async () => {
  const {rows:ownerRows}=await db.query<{id:string}>('SELECT id FROM stunna.athletes WHERE auth0_sub=$1',[owner])
  const id=randomUUID()
  await db.query(
    "INSERT INTO stunna.body_measurements(id,athlete_id,kind,value,unit,measured_at,time_zone,source) VALUES ($1,$2,'waist',34,'in','2026-10-07T00:30:00Z','Asia/Tokyo','api')",
    [id,ownerRows[0].id],
  )
  const tokyoDay=await read(principal,{category:'measurements',query:'waist',fromDate:'2026-10-07',toDate:'2026-10-07'})
  assert.deepEqual(tokyoDay.records.map(x=>x.id),[id])
  assert.equal(tokyoDay.records[0].date,'2026-10-07')
  assert.equal(tokyoDay.records[0].details.measurementTimeZone,'Asia/Tokyo')
  const priorChicagoDate=await read(principal,{category:'measurements',query:'waist',fromDate:'2026-10-06',toDate:'2026-10-06'})
  assert.equal(priorChicagoDate.records.length,0)
})

test('existing MCP connection exposes read-only history with owner scope and structured results', async () => {
  const server = createEricHealthMcpServer(false,{
    canReadOura:false,trainingPrincipal:principal,historyReader:read,
  })
  const client = new Client({name:'stunna-history-synthetic-client',version:'1.0.0'})
  const [a,b]=InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a),client.connect(b)])
  try {
    const tools = await client.listTools()
    assert.ok(tools.tools.some(x=>x.name==='get_training_history'))
    assert.ok(tools.tools.some(x=>x.name==='get_training_context'))
    assert.ok(tools.tools.some(x=>x.name==='get_saved_workout_results'))
    const result = await client.callTool({name:'get_training_history',arguments:{fromDate:'2026-10-06',toDate:'2026-10-06',category:'benchmarks'}})
    assert.notEqual(result.isError,true)
    assert.equal((result.structuredContent as {records:unknown[]}).records.length,2)
  } finally {
    await client.close()
    await server.close()
  }
})

test('retrospective links distinguish a noon convention, recorded import, uncertain metadata and live noon',async()=>{
  const {rows:[block]}=await db.query<{id:string;athlete_id:string}>('SELECT id,athlete_id FROM stunna.training_blocks LIMIT 1')
  const add=async (time:string,purpose:string,notes:string,source:string)=>{
    const plan=randomUUID(),id=randomUUID()
    await db.query("INSERT INTO stunna.planned_sessions(id,athlete_id,block_id,planned_on,time_zone,kind,purpose,source) VALUES($1,$2,$3,'2026-10-22','America/Chicago','strength',$4,$5)",[plan,block.athlete_id,block.id,purpose,source])
    await db.query("INSERT INTO stunna.actual_sessions(id,athlete_id,planned_session_id,started_at,completed_at,status,notes,source) VALUES($1,$2,$3,$4,$4::timestamptz+interval '10 minutes','completed',$5,'manual')",[id,block.athlete_id,plan,time,notes])
    return id
  }
  const noon='2026-10-22T17:00:00Z',early='2026-10-22T12:30:00Z'
  const notes='Source row: synthetic:ledger:alpha; Standardized Chicago noon; actual start unknown. Four reps prescribed; actual reps not recorded or confirmed.'
  const anchored=await add(noon,'Retrospective link',notes,'reviewed_import')
  const prose=await add(noon,'Retrospective link','Source: Synthetic Journal row 5. Start time was standardized to noon Chicago; unknown actual start','reviewed_import')
  const recorded=await add(early,'Retrospective link','Recorded start time: 07:30; source reference: synthetic:ledger:beta','reviewed_import')
  const ambiguous=await add(noon,'Retrospective link','Source time unknown','reviewed_import')
  const disputedNotes=[
    'Standardized Chicago noon; Standardized Chicago noon was not used',
    'Standardized Chicago noon; Noon convention is not confirmed; actual start unknown',
    'Noon convention is not confirmed; actual start unknown; Standardized Chicago noon',
    'Standardized noon; recorded start time is uncertain',
    'Recorded start time: 12:00; actual start unknown',
  ]
  const disputed=[]
  for (const note of disputedNotes) disputed.push(await add(noon,'Retrospective link',note,'reviewed_import'))
  const conflict=await add(noon,'Retrospective link','Standardized noon; Recorded start time: 12:00; Source row: A; Source row: B','reviewed_import')
  const uncertain=await add(noon,'Retrospective link','Source row: synthetic:one; Standardized Chicago noon is not confirmed; actual start unknown','reviewed_import')
  const qualified=await add(noon,'Retrospective link','Standardized noon was proposed but never confirmed','reviewed_import')
  const missingRef=await add(noon,'Retrospective link','Source row: unknown. Standardized Chicago noon. actual start unknown','reviewed_import')
  const dottedRef=await add(noon,'Retrospective link','Source row: synthetic:journal.v2#A-1. Standardized Chicago noon. actual start unknown','reviewed_import')
  const live=await add(noon,'Live training',notes,'manual')
  const page=await read(principal,{category:'workouts',fromDate:'2026-10-22',toDate:'2026-10-22'})
  assert.equal(page.records.length,10+disputedNotes.length)
  const byId=(id:string)=>page.records.find(r=>r.id===id)!
  assert.deepEqual([byId(anchored).source,byId(anchored).sourceReference,byId(anchored).timePrecision],['reviewed_import','synthetic:ledger:alpha','standardized_noon'])
  assert.deepEqual([byId(prose).timePrecision,byId(prose).sourceReference],['standardized_noon','Synthetic Journal row 5'])
  assert.equal(byId(anchored).details.notes,notes)
  assert.equal(byId(anchored).details.actualSource,'manual')
  assert.equal(byId(anchored).details.sessionId,anchored)
  assert.deepEqual([byId(recorded).source,byId(recorded).timestamp,byId(recorded).timePrecision],['reviewed_import',new Date(early).toISOString(),'recorded'])
  assert.deepEqual([byId(ambiguous).timePrecision,byId(ambiguous).sourceReference],['stored',null])
  assert.deepEqual([byId(conflict).timePrecision,byId(conflict).sourceReference],['stored',null])
  for (const [i,id] of disputed.entries()) {
    assert.equal(byId(id).timePrecision,'stored',disputedNotes[i])
    assert.equal(byId(id).details.notes,disputedNotes[i])
    assert.equal(byId(id).timestamp,new Date(noon).toISOString())
  }
  assert.equal(byId(uncertain).timePrecision,'stored')
  assert.equal(byId(qualified).timePrecision,'stored')
  assert.deepEqual([byId(missingRef).sourceReference,byId(missingRef).timePrecision],[null,'standardized_noon'])
  assert.equal(byId(dottedRef).sourceReference,'synthetic:journal.v2#A-1')
  assert.deepEqual([byId(live).timePrecision,byId(live).source],['recorded','manual'])
  const [measurement]=(await read(principal,{category:'measurements',limit:1})).records
  assert.equal(measurement.timePrecision,'stored');assert.equal(measurement.sourceReference,null)
})

test('legacy retrospective headers preserve source identity, explicit timing and raw notes', async()=>{
  const header='HISTORICAL IMPORT (SYNTHETIC_LOG.md, 2025-01-01 source snapshot, row '
  const anchor=header+'1); 12:00 noon America/Chicago standardized; actual start unknown.'
  const observed=header+'2); observed workout start.'
  const summer='2025-07-12T17:00:00Z',winter='2025-01-12T18:00:00Z'
  const cases=[
    [anchor,summer,'standardized_noon'],[anchor,winter,'standardized_noon'],
    [observed+' Used the clock to time four intervals.',summer,'recorded'],
    ...[observed,anchor].flatMap(header=>['Rest time was not recorded.','Interval time is unknown.'].map(prose=>
      [header+' '+prose,summer,header===anchor?'standardized_noon':'recorded'])),
    [observed,'2025-01-12T15:20:00Z','recorded'],[anchor,'2025-07-12T18:00:00Z','stored'],
    [anchor+' Observed workout start.',summer,'stored'],[observed+' Actual start unknown.',winter,'stored'],
    [anchor.replace('standardized;', 'standardized but unconfirmed;'),summer,'stored'],
    [header+'1); unknown.',summer,'stored'],
    ...['Clock time was not recorded.','Clock time is unknown.','The recorded clock time is unconfirmed.',
      'Start was not recorded.'].map(clause=>[observed+' '+clause,summer,'stored']),
  ]
  for(const [index,[notes,started_at,expected]] of cases.entries()){
    for(const pinned of [false,true]){
      const id='synthetic-session-'+index
      const reader=createTrainingHistoryReader(()=>({transaction:async(_subject,work)=>work({
        query:async<T>(sql:string)=>({rows:(sql.includes('FROM stunna.athletes')?[{id:'owner',time_zone:'America/Chicago'}]:
          sql.includes('FROM stunna.actual_sessions')?[{id,started_at,pinned,purpose:'Retrospective link',source:'manual',plan_source:'reviewed_import',notes}]:[]) as T[]})
      })}))
      const [record]=(await reader(principal,{category:'workouts'})).records
      assert.equal(record.timePrecision,pinned?'recorded':expected)
      assert.equal(record.sourceReference,pinned?null:'SYNTHETIC_LOG.md, 2025-01-01 source snapshot, row '+(notes.startsWith(header+'2)')?'2':'1'))
      assert.equal(record.details.sessionId,id);assert.equal(record.details.notes,notes)
      assert.equal(record.timestamp,new Date(started_at).toISOString())
    }
  }
})

test('exact keys page latest logged sets and separate keyed benchmarks across dates',async()=>{
  const service=createTrainingService(database)
  const writer={...principal,scopes:['training.read','training.write'] as const}
  const {rows:[block]}=await db.query<{id:string;athlete_id:string}>('SELECT id,athlete_id FROM stunna.training_blocks LIMIT 1')
  const command=(fields:object)=>({idempotencyKey:randomUUID(),reason:'Synthetic exercise history',...fields})
  const key='goblet-squat'
  for(const [day,unit,basis] of [['2026-10-09','kg','per_hand'],['2026-10-10','lb','total']]){
    const plan=randomUUID()
    const exercise={key,name:'Goblet squat',equipment:'Kettlebell',sets:2,reps:12,target:null,durationSeconds:null,restSeconds:null,notes:null}
    await db.query("INSERT INTO stunna.planned_sessions(id,athlete_id,block_id,planned_on,time_zone,kind,purpose,source) VALUES($1,$2,$3,$4,'America/Chicago','strength','goblet-squat','manual')",[plan,block.athlete_id,block.id,day])
    await db.query("INSERT INTO stunna.prescription_revisions(athlete_id,planned_session_id,revision,title,exercises,change_reason,source) VALUES($1,$2,1,'Fixture',$3,'Fixture','manual')",
      [block.athlete_id,plan,JSON.stringify([exercise,{...exercise,key:'paused-goblet-squat'}])])
    const {workout}=await service.write(writer,command({operation:'start_workout',plannedSessionId:plan,expectedSessionRevision:0,expectedPrescriptionRevision:1}))
    await db.query('UPDATE stunna.actual_sessions SET started_at=$2 WHERE id=$1',[workout!.id,day==='2026-10-09'?'2026-10-10T18:00:00Z':'2026-10-09T18:00:00Z'])
    let sessionRevision=1
    for(const [index,rev] of [[0,0],[0,1],[1,0]]){
      const saved=await service.write(writer,command({operation:'log_workout',sessionId:workout!.id,
        expectedSessionRevision:sessionRevision,expectedItemRevision:rev,item:{kind:'strength_set',setOrdinal:1,
          occurrenceId:workout!.snapshot!.occurrences[index].id,actual:{source:'user_reported',reps:rev ? null : 8,
            rpe:null,load:{value:rev ? 0 : 12,unit,basis}}}}))
      sessionRevision=saved.sessionRevision!
    }
  }
  const filters={exerciseKey:key,fromDate:'2026-10-01',toDate:'2026-10-31'}
  const all=await read(principal,filters)
  assert.deepEqual(all.records.map(r=>r.category),['strength_set','strength_set','benchmark'])
  assert.deepEqual(all.records.map(r=>r.date),['2026-10-10','2026-10-09','2026-10-06'])
  for(const [i,r] of all.records.slice(0,2).entries()){
    assert.equal(r.details.revision,2)
    assert.deepEqual(r.details.actual,{reps:null,rpe:null,source:'user_reported',load:{value:0,unit:i?'kg':'lb',basis:i?'per_hand':'total'}})
  }
  for(let offset=0;offset<3;offset++){
    const page=await read(principal,{...filters,limit:1,offset})
    assert.equal(page.records[0].id,all.records[offset].id)
    assert.equal(page.hasMore,offset<2)
  }
  assert.equal((await read(principal,{exerciseKey:'strength'})).records.length,0)
  assert.equal((await read(principal,{exerciseKey:'deadlift'})).records.length,0)
  assert.equal((await read(principal,{...filters,category:'benchmarks'})).records.length,1)
  await assert.rejects(read(principal,{...filters,query:'squat'}),reject(400))
})

test('confirmed measurement uses existing write, exact stored readback, audit and replay',async()=>{
  const service=createTrainingService(database)
  const adapter=createMcpTrainingActuals(()=>service)
  const writer={...principal,scopes:['training.read','training.write'] as const}
  const input={ownerConfirmed:true as const,measurement:{kind:'waist' as const,value:33.25,unit:'in' as const,
    measuredAt:'2026-10-01T21:30:00-05:00',timeZone:'America/Chicago'},reason:'Synthetic explicit confirmation',idempotencyKey:randomUUID()}
  await assert.rejects(adapter.recordMeasurement(principal,input),reject(403))
  await assert.rejects(adapter.recordMeasurement({...writer,subject:other},input),reject(403))
  await assert.rejects(adapter.recordMeasurement(writer,{...input,ownerConfirmed:false as true}))
  await assert.rejects(adapter.recordMeasurement(writer,{...input,measurement:{...input.measurement,unit:'kg'}}))
  const client=new Client({name:'synthetic-confirmed-measurement',version:'1'})
  const server=createEricHealthMcpServer(false,{trainingPrincipal:writer,actualsAdapter:adapter,historyReader:read})
  const [a,b]=InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a),client.connect(b)])
  try {
    const response=await client.callTool({name:'record_body_measurement',arguments:input})
    assert.notEqual(response.isError,true)
    assert.equal((response.structuredContent as {value:number}).value,33.25)
    const page=await client.callTool({name:'get_training_history',arguments:{exerciseKey:'goblet-squat',limit:1}})
    assert.notEqual(page.isError,true)
    assert.equal((page.structuredContent as {records:{category:string}[]}).records[0].category,'strength_set')
  } finally {await client.close();await server.close()}
  const saved=await adapter.recordMeasurement(writer,input)
  assert.equal(saved.value,33.25)
  assert.equal(new Date(saved.measured_at).toISOString(),'2026-10-02T02:30:00.000Z')
  assert.deepEqual(await adapter.recordMeasurement(writer,input),saved)
  await assert.rejects(adapter.recordMeasurement(writer,{...input,measurement:{...input.measurement,value:32}}),reject(409))
  assert.equal((await db.query('SELECT id FROM stunna.audit_events WHERE entity_id=$1',[saved.id])).rows.length,1)
})

test('read-only imported modality audit binds reviewed source to exact session and plan',async()=>{
  const sql=await readFile(new URL('../scripts/audit/imported-modality.sql',import.meta.url),'utf8')
  const {rows:[block]}=await db.query<{id:string;athlete_id:string}>('SELECT id,athlete_id FROM stunna.training_blocks LIMIT 1')
  const plan=randomUUID(),session=randomUUID()
  const evidence='Source row: synthetic:ledger:cycle-50; observed cycling'
  await db.query("INSERT INTO stunna.planned_sessions(id,athlete_id,block_id,planned_on,time_zone,kind,purpose,source) VALUES($1,$2,$3,'2026-10-02','UTC','strength','Retrospective link','reviewed_import')",[plan,block.athlete_id,block.id])
  await db.query("INSERT INTO stunna.actual_sessions(id,athlete_id,planned_session_id,started_at,status,notes,source) VALUES($1,$2,$3,now(),'in_progress',$4,'manual')",[session,block.athlete_id,plan,evidence])
  const audit=(sub:string,planId:string,proposed:string)=>database.transaction(sub,tx=>tx.query(sql,[session,planId,'strength',proposed]))
  const result=await audit(owner,plan,'bike')
  assert.equal(result.rows.length,1)
  assert.equal(result.rows[0].original_evidence,evidence)
  assert.equal(result.rows[0].stored_kind,'strength')
  assert.equal(result.rows[0].proposed_kind,'bike')
  assert.equal((await audit(owner,plan,'strength')).rows.length,0)
  assert.equal((await audit(owner,randomUUID(),'bike')).rows.length,0)
  assert.equal((await audit(other,plan,'bike')).rows.length,0)
})

test('performance reads isolate measurement dates, exercise keys and owner scope',async()=>{
  const {readPerformance}=await import('../lib/training/performance')
  const clock=()=>new Date('2026-11-01T18:00:00Z')
  const readView=(p:TrainingPrincipal,range:string,view:string)=>readPerformance(p,range,view,()=>database,clock)
  const month=await readView(principal,'four','body')
  assert.deepEqual(month.measurements.map(m=>Number(m.value)).sort((a,b)=>a-b),[34,35,188])
  assert.ok((await readView(principal,'all','body')).measurements.some(m=>Number(m.value)===190))
  assert.equal((await readView(principal,'block','body')).measurements.length,0)
  const keys=(await readView(principal,'all','strength')).exercises.map(m=>m.key)
  assert.ok(!keys.includes('goblet-squat'))
  assert.ok(!keys.includes('treadmill-run'))
  assert.ok((await read(principal,{exerciseKey:'goblet-squat'})).records.length)
  assert.ok(!keys.includes('deadlift'))
  await assert.rejects(readView({...principal,subject:other},'all','body'),reject(403))
})

test('Performance retains an unclosed overdue block and reads corrected carry interval actuals',async()=>{
  const {readPerformance}=await import('../lib/training/performance')
  const {rows:[block]}=await db.query<{id:string;athlete_id:string}>('SELECT id,athlete_id FROM stunna.training_blocks LIMIT 1')
  const id=randomUUID(),plan=randomUUID()
  await db.query("INSERT INTO stunna.training_blocks(id,athlete_id,title,goal,starts_on,ends_on,source) VALUES($1,$2,'Synthetic strategy','Fixture','2026-10-01','2026-10-12','manual')",[id,block.athlete_id])
  await db.query("INSERT INTO stunna.block_context_revisions(athlete_id,block_id,revision,context,change_reason) VALUES($1,$2,1,$3,'fixture')",[block.athlete_id,id,JSON.stringify({strategy:{status:'active',startsOn:'2026-10-01',endsOn:'2026-10-12',plan:{title:'Synthetic strategy',evidenceReferences:[]}}})])
  await db.query("INSERT INTO stunna.planned_sessions(id,athlete_id,block_id,planned_on,time_zone,kind,purpose,source) VALUES($1,$2,$3,'2026-10-20','UTC','strength','Synthetic carry','manual')",[plan,block.athlete_id,block.id])
  const key='synthetic-loaded-carry',exercise={key,name:'Synthetic loaded carry',sets:null,reps:null,target:null,durationSeconds:null,restSeconds:null,notes:null,intervalBlocks:[{repeat:1,segments:[{phase:'work',modality:'run',label:'Carry',durationSeconds:600,targets:[],rpe:null}]}]}
  await db.query("INSERT INTO stunna.prescription_revisions(athlete_id,planned_session_id,revision,title,exercises,change_reason,source) VALUES($1,$2,1,'Synthetic carry',$3,'Fixture','synthetic')",[block.athlete_id,plan,JSON.stringify([exercise])])
  const service=createTrainingService(database)
  const writer={...principal,scopes:['training.read','training.write'] as const}
  const write=(v:object)=>service.write(writer,{...v,reason:'Synthetic fixture',idempotencyKey:randomUUID()})
  const {workout}=await write({operation:'start_workout',plannedSessionId:plan,expectedSessionRevision:0,expectedPrescriptionRevision:1})
  const occurrence=workout!.snapshot!.occurrences.find(o=>o.type==='interval')!
  await db.query("UPDATE stunna.actual_sessions SET started_at='2026-10-20T12:00:00Z' WHERE id=$1",[workout!.id])
  for(const rev of [0,1])await write({operation:'log_workout',sessionId:workout!.id,expectedSessionRevision:rev+1,expectedItemRevision:rev,
    item:{kind:'interval',occurrenceId:occurrence.id,actual:{metrics:[{metric:'duration',value:30+rev,unit:'s'},{metric:'distance',value:20,unit:'m'}],rpe:null,source:'user_reported'}}})
  const clock=()=>new Date('2026-11-01T12:00:00Z')
  const result=await readPerformance(principal,'block','strength',()=>database,clock)
  assert.equal(result.start,'2026-10-01')
  assert.equal(result.block?.endsOn,'2026-10-12')
  assert.ok(!result.exercises.some(e=>e.key===key))
  assert.ok((await readPerformance(principal,'block','body',()=>database,clock)).measurements.some(m=>Number(m.value)===188))
  const reader=createTrainingHistoryReader(()=>database,{includeIntervals:true})
  const {records}=await reader(principal,{exerciseKey:key,fromDate:result.start,toDate:result.today})
  assert.equal(records.length,1)
  assert.equal(records[0].category,'interval')
  assert.equal(records[0].details.revision,2)
  assert.equal(records[0].details.plannedSessionId,plan)
  assert.deepEqual(records[0].details.actual,{metrics:[{metric:'duration',value:31,unit:'s'},{metric:'distance',value:20,unit:'m'}],rpe:null,source:'user_reported'})
  assert.equal((await read(principal,{exerciseKey:key})).records.length,0)
})

test('Performance uses 28 local dates and returns the last measurement outside an empty period',async()=>{
  const {readPerformance}=await import('../lib/training/performance')
  const at=(date:string)=>readPerformance(principal,'four','body',()=>database,()=>new Date(date))
  const lastDay=await at('2026-11-12T04:00:00Z')
  assert.equal(lastDay.today,'2026-11-11')
  assert.equal(lastDay.start,'2026-10-15')
  assert.ok(lastDay.measurements.some(m=>Number(m.value)===188))
  const next=await at('2026-11-12T12:00:00Z')
  assert.equal(next.start,'2026-10-16')
  assert.equal(next.last?.weight,'2026-10-15')
  assert.ok(!next.measurements.some(m=>m.kind==='weight'))
})

test('reviewed table rows round trip through RLS, canonical history, corrections and period references',async()=>{
  const {reconcile}=await import('../scripts/reconcile-training')
  const {strengthTrends}=await import('../lib/training/performance-trends')
  const writer={...principal,scopes:['training.read','training.write'] as const}
  // Simulate a separately authorized importer in the disposable database only.
  await db.exec('CREATE ROLE synthetic_import; GRANT stunna_runtime TO synthetic_import; GRANT INSERT ON stunna.exercise_benchmarks TO synthetic_import')
  const importer:TrainingDatabase={transaction:(subject,work)=>db.transaction(async tx=>{
    await tx.exec('SET LOCAL ROLE synthetic_import')
    await tx.query("SELECT set_config('stunna.subject',$1,true)",[subject])
    return work(tx as Queryable)
  })}
  const row=(source:string,date:string,exposure:string,ordinal:number,rpe:number|null)=>({
    kind:'observation',source,id:randomUUID(),reason:'Synthetic table row',date,confirmed:true,
    actual:{version:'actual-v1',exposure,ordinal,revision:1,originalKey:ordinal===1?'barbell-bench-press':'bench-press',
      anchor:'chicago-noon',context:'training',equipment:'Barbell',status:'completed',precision:'exact',sessionRpe:9,
      set:{reps:6,rpe,...(rpe!==null&&{rpeScale:'lifting-rpe-rir'}),load:{value:185,unit:'lb',basis:'total'}}}})
  const first=row('a','2026-01-02','first',1,8)
  const later=row('c','2026-01-18','later',2,8)
  later.actual.set.load.value=195
  const range={...row('d','2026-01-19','range',1,null)}
  const facts=[first,row('b','2026-01-18','later',1,null),later,
    {...range,actual:{...range.actual,set:undefined,precision:'range',evidence:'6–8 reps'}},
    {kind:'measurement',id:randomUUID(),source:'check-in',reason:'Confirmed late',ownerConfirmed:true,
      measurement:{kind:'weight',value:80,unit:'kg',timeZone:'America/Chicago',measuredAt:'2026-01-16T18:00:00Z'}},
    {kind:'disposition',id:randomUUID(),source:'device-copy',domain:'device',reason:'Same activity',outcome:'duplicate',reference:'paired-fit'}]
  const input={inventory:facts.map(f=>f.source),facts,cutover:'2026-01-31',from:'2026-01-04',expectedEligible:1}
  await assert.rejects(reconcile(importer,principal,input),reject(403))
  await assert.rejects(reconcile(importer,{...writer,subject:other},input),reject(403))
  await assert.rejects(reconcile(database,writer,input),/permission denied/)
  await assert.rejects(reconcile(importer,writer,{...input,inventory:[]}))
  const preview=await reconcile(importer,writer,input)
  assert.equal(preview.before.eligible,0)
  assert.equal(preview.after.eligible,1)
  assert.equal(preview.after.body[0].points.length,1)
  const filters={exerciseKey:'bench-press',toDate:input.cutover}
  assert.equal((await read(principal,filters)).records.length,0)
  await assert.rejects(reconcile(importer,writer,{...input,expectedEligible:2},preview.digest),/changed/)
  await reconcile(importer,writer,input,preview.digest)
  const replay=await reconcile(importer,writer,input,preview.digest)
  assert.ok(replay.results.filter(r=>r.source!=='device-copy').every(r=>r.outcome==='replay'))
  assert.equal((await read(principal,{...filters,exactKey:true})).records.length,1)
  const all=(await read(principal,{...filters,exerciseKey:'barbell-bench-press'})).records
  assert.equal(all.length,4)
  const series=strengthTrends('bench-press',all,input.from)[0]
  assert.equal(series.baseline?.date,'2026-01-02')
  assert.equal(series.points.length,1)
  assert.equal(series.points[0].id,later.id)
  assert.equal(series.rows.filter(r=>r.values.estimate).length,1)
  const duplicate={...later,id:randomUUID(),source:'duplicate'}
  await assert.rejects(reconcile(importer,writer,{...input,inventory:['duplicate'],facts:[duplicate]}),/Duplicate exposure/)
  const otherExposure={...duplicate,actual:{...duplicate.actual,exposure:'evening'}}
  await assert.rejects(reconcile(importer,writer,{...input,inventory:['duplicate'],facts:[otherExposure]}),/overlap/)
  const separate={...otherExposure,independentOf:all.filter(r=>r.date===later.date).map(r=>r.id)}
  const two=await reconcile(importer,writer,{...input,inventory:['duplicate'],facts:[separate],expectedEligible:2})
  assert.equal(two.after.eligible,2)
  const correction={...later,source:'correction',id:randomUUID(),actual:{...later.actual,supersedes:later.id,revision:2,set:{...later.actual.set,reps:7}}}
  const v2={...input,inventory:['correction'],facts:[correction]}
  const dry=await reconcile(importer,writer,v2)
  await reconcile(importer,writer,v2,dry.digest)
  const corrected=(await read(principal,filters)).records
  assert.equal(corrected.length,4)
  assert.ok(corrected.some(r=>r.id===correction.id))
  assert.ok(!corrected.some(r=>r.id===later.id))
  assert.equal((await db.query('SELECT id FROM stunna.exercise_benchmarks WHERE id=$1',[later.id])).rows.length,1)
  await assert.rejects(reconcile(importer,writer,{...v2,inventory:['replacement'],facts:[{...correction,source:'replacement',id:randomUUID()}]}),/stale/)
  await assert.rejects(reconcile(importer,writer,{...v2,facts:[{...correction,confirmed:false}]}),/collision/)
})

test('forward canonical capture excludes incomplete and corrected missed sessions without reopening them',async()=>{
 const {strengthTrends}=await import('../lib/training/performance-trends')
 const {reconcile}=await import('../scripts/reconcile-training')
 const writer={...principal,scopes:['training.read','training.write'] as const}
 const service=createTrainingService(database,()=>new Date('2026-04-02T15:00Z'))
 const write=(v:object)=>service.write(writer,{...v,reason:'Synthetic new workout',idempotencyKey:randomUUID()})
 const lift={key:'barbell-bench-press',name:'Bench Press',equipment:'Barbell',sets:1,reps:5,target:null,durationSeconds:null,restSeconds:null,notes:null}
 const publish={operation:'publish_approved_workout',newPlan:{date:'2026-04-02',timeZone:'America/Chicago',kind:'strength',purpose:'Normal'},
   expectedPrescriptionRevision:0,title:'Test',overview:null,exercises:[lift],approvalNote:'Synthetic approval'}
 await assert.rejects(write({...publish,exercises:[lift,{...lift,key:'bench-press'}]}),reject(400))
 const {plannedSessionId}=await write(publish)
 const {workout}=await write({operation:'start_workout',plannedSessionId,expectedSessionRevision:0,expectedPrescriptionRevision:1})
 assert.equal(workout!.snapshot!.exercises[0].key,'bench-press')
 const sessionId=workout!.id
 await db.query("UPDATE stunna.actual_sessions SET started_at='2026-04-02T15:00Z' WHERE id=$1",[sessionId])
 await write({operation:'log_workout',sessionId,expectedSessionRevision:1,expectedItemRevision:0,
   item:{kind:'strength_set',setOrdinal:1,occurrenceId:workout!.snapshot!.occurrences[0].id,
   actual:{source:'user_reported',reps:5,load:{value:90,basis:'total',unit:'kg'},rpe:8.5,rpeScale:'lifting-rpe-rir'}}})
 const trend=async()=>strengthTrends('bench-press',(await read(principal,{exerciseKey:'barbell-bench-press',fromDate:'2026-04-01',toDate:'2026-04-05'})).records)[0]
 assert.equal((await trend()).points.length,0)
 await write({operation:'complete_workout',sessionId,expectedSessionRevision:2,sessionRpe:5})
 assert.equal((await trend()).metric,'estimate')
 const fact={kind:'status',id:randomUUID(),source:'correction missed',reason:'confirmed missed',sessionId,sessionRevision:3,expectedRevision:0,status:'missed'}
 const input={facts:[fact],inventory:[fact.source],from:'2026-04-01',cutover:'2026-04-05',expectedEligible:0}
 const dry=await reconcile(database,writer,input)
 assert.equal(dry.before.eligible,1)
 assert.equal(dry.after.completed,0)
 await reconcile(database,writer,input,dry.digest)
 assert.equal((await trend()).points.length,0)
 assert.equal((await service.results(writer,sessionId)).status,'completed')
 assert.equal((await service.results(writer,sessionId)).historicalStatus,'missed')
 await assert.rejects(reconcile(database,writer,{...input,inventory:['second'],facts:[{...fact,source:'second',id:randomUUID()}]}),/Stale/)
})

test('link an existing week and supersede a measurement without rewriting original evidence',async()=>{
 const {reconcile}=await import('../scripts/reconcile-training')
 const writer={...principal,scopes:['training.read','training.write'] as const}
 const {rows:[a]}=await db.query<{id:string}>('SELECT id FROM stunna.athletes WHERE auth0_sub=$1',[owner])
 const weekId=randomUUID(),strategyId=randomUUID()
 await db.query("INSERT INTO stunna.training_blocks(id,athlete_id,title,goal,starts_on,ends_on,source) VALUES($1,$2,'Week','Test','2026-05-03','2026-05-09','manual'),($3,$2,'Block','Test','2026-05-01','2026-05-31','manual')",[weekId,a.id,strategyId])
 await db.query("INSERT INTO stunna.block_context_revisions(athlete_id,block_id,revision,context,change_reason) VALUES($1,$2,1,$3,'Test'),($1,$4,1,$5,'Test')",[a.id,strategyId,JSON.stringify({strategy:{status:'closed',startsOn:'2026-05-01',endsOn:'2026-05-31'}}),weekId,JSON.stringify({weeklyStructure:[],progressionRules:[],sourceReferences:['test']})])
 const measurement={kind:'waist',unit:'cm',value:80,measuredAt:'2026-05-05T12:00:00Z',timeZone:'UTC'}
 const original=await createTrainingService(database).write(writer,{operation:'record_observation',measurement,idempotencyKey:randomUUID(),reason:'test'})
 const facts=[{id:randomUUID(),source:'week',reason:'verified',kind:'week',weekId,strategyId,expectedRevision:1,strategyRevision:1},
 {id:randomUUID(),source:'waist',reason:'verified',kind:'measurement',measurement:{...measurement,value:82},supersedes:original.measurementId,ownerConfirmed:true}]
 const m={inventory:['week','waist'],facts,expectedEligible:0,from:'2026-05-01',cutover:'2026-05-31'}
 const preview=await reconcile(database,writer,m)
 const result=await reconcile(database,writer,m,preview.digest)
 assert.equal(result.after.blocks.find(b=>b.block_id===weekId)?.parent,strategyId)
 assert.equal(result.after.body[1].points.length,1)
 assert.equal(result.after.body[1].points[0].imperial,82/2.54)
 assert.equal((await createTrainingService(database).measurement(principal,original.measurementId!)).value,80)
 const page=await read(principal,{category:'measurements',fromDate:m.from,toDate:m.cutover})
 assert.equal(page.records.length,1)
 assert.equal(page.records[0].details.value,82)
})

test('a revision-zero Sunday week overlapping a Monday strategy remains readable through linkage rehearsal, commit and replay', async () => {
  const { reconcile } = await import('../scripts/reconcile-training')
  const { createTrainingContextReader } = await import('../lib/training/context')
  const writer = { ...principal, scopes: ['training.read', 'training.write'] as const }
  const weekId = randomUUID(), strategyId = randomUUID(), planId = randomUUID()
  const { rows: [athlete] } = await db.query<{id:string}>('SELECT id FROM stunna.athletes WHERE auth0_sub=$1', [owner])
  await db.query(`INSERT INTO stunna.training_blocks(id,athlete_id,title,goal,starts_on,ends_on,source) VALUES
    ($1,$2,'Legacy','Keep','2026-06-07','2026-06-13','manual'),
    ($3,$2,'Strategy','Keep','2026-06-08','2026-06-30','manual')`, [weekId,athlete.id,strategyId])
  await db.query(`INSERT INTO stunna.block_context_revisions(athlete_id,block_id,revision,context,change_reason)
    VALUES ($1,$2,1,$3,'Synthetic strategy')`, [athlete.id,strategyId,JSON.stringify({
      strategy:{status:'closed',startsOn:'2026-06-08',endsOn:'2026-06-30'}
    })])
  await db.query(`INSERT INTO stunna.planned_sessions(id,athlete_id,block_id,scheduled_at,time_zone,kind,purpose,source)
    VALUES ($1,$2,$3,'2026-06-09T15:00Z','America/Chicago','strength','Preserve','manual')`,[planId,athlete.id,weekId])
  const context = createTrainingContextReader(() => database)
  const workout = async () => (await context(principal,{date:'2026-06-09'})).workouts.find(w=>w.id===planId)!
  const before = await workout()
  assert.equal(before.block.methodology,null)
  const input = {inventory:['legacy-link'],cutover:'2026-06-30',from:'2026-06-01',expectedEligible:0,
    facts:[{id:randomUUID(),kind:'week',source:'legacy-link',reason:'Synthetic link',weekId,strategyId,
      strategyRevision:1,expectedRevision:0}]}
  const dry = await reconcile(database,writer,input)
  assert.deepEqual(await workout(),before)
  await reconcile(database,writer,input,dry.digest)
  const linked = await workout()
  assert.deepEqual(linked,{...before,block:{...before.block,methodology:{
    weeklyStructure:[],progressionRules:[],sourceReferences:[],strategicBlockId:strategyId,revision:1
  }}})
  await reconcile(database,writer,input,dry.digest)
  assert.deepEqual(await workout(),linked)
})

test('restricted reconciliation: exact event, set, independent measurements, correction and reversal',async()=>{
 const {executePrivate,readTables,appendTables}=await import('../scripts/private-reconciliation')
 const {strengthTrends}=await import('../lib/training/performance-trends')
 const {readPerformance}=await import('../lib/training/performance')
 await db.exec(await fixture('009_source_evidence'))
 await db.exec(await fixture('010_paired_source_links'))
 await db.exec(`CREATE ROLE stunna_import NOINHERIT NOBYPASSRLS;
 GRANT USAGE ON SCHEMA stunna TO stunna_import;
 GRANT SELECT ON stunna.athletes,stunna.${readTables.join(',stunna.')} TO stunna_import;
 GRANT SELECT, INSERT ON stunna.${appendTables.join(',stunna.')} TO stunna_import;
 GRANT INSERT(id,auth0_sub),UPDATE(id) ON stunna.athletes TO stunna_import;`)
 const restricted:TrainingDatabase={transaction:(subject,work)=>db.transaction(async tx=>{
   await tx.exec('SET LOCAL ROLE stunna_import')
   await tx.query("SELECT set_config('stunna.subject',$1,true)",[subject])
   return work(tx as Queryable)
 })}
 const writer={...principal,scopes:['training.read','training.write'] as const}
 const service=createTrainingService(database,()=>new Date('2026-02-02T15:00Z'))
 const write=(v:object)=>service.write(writer,{...v,reason:'Synthetic reconciliation',idempotencyKey:randomUUID()})
 const publish=()=>write({operation:'publish_approved_workout',newPlan:{date:'2026-02-02',timeZone:'America/Chicago',kind:'strength',purpose:'Test'},
   expectedPrescriptionRevision:0,title:'Test',overview:null,exercises:[{key:'standing-barbell-ohp',name:'OHP',equipment:'Barbell',sets:1,reps:5,target:null,durationSeconds:null,restSeconds:null,notes:null}],approvalNote:'Synthetic approval'})
 const {plannedSessionId}=await publish()
 const {workout}=await write({operation:'start_workout',plannedSessionId,expectedSessionRevision:0,expectedPrescriptionRevision:1})
 const sessionId=workout!.id,occurrenceId=workout!.snapshot!.occurrences[0].id
 const originalAt='2026-02-02T15:00:00Z'
 await db.query('UPDATE stunna.actual_sessions SET started_at=$1 WHERE id=$2',[originalAt,sessionId])
 const original={source:'user_reported',reps:6,rpe:null,load:{value:75,basis:'per_hand',unit:'lb'}}
 const logged=await write({operation:'log_workout',sessionId,expectedSessionRevision:1,expectedItemRevision:0,
   item:{kind:'strength_set',setOrdinal:1,occurrenceId,actual:original}})
 await write({operation:'complete_workout',sessionRpe:5,sessionId,expectedSessionRevision:2})
 const item=(source:string)=>({id:randomUUID(),source,reason:'Synthetic source row'})
 const base={sessionId,sessionRevision:3,expectedRevision:0}
 const event={...item('event'),...base,kind:'event',planId:plannedSessionId,planRevision:1,originalAt,originalKind:'strength',date:'2026-02-05',modality:'mixed'}
 const actual={...original,load:{...original.load,basis:'total'},rir:1.5}
 const patch={...item('corrected'),...base,kind:'set',occurrenceId,ordinal:1,entryId:logged.entryId,entryRevision:1,original,actual}
 const extra={...patch,...item('extra'),ordinal:2,entryId:null,entryRevision:0,original:null,actual:{...actual,reps:7}}
 const weight={...item('date-only-weight'),kind:'measurement',ownerConfirmed:true,measurement:{kind:'weight',unit:'lb',value:180,date:'2026-02-06'}}
 const waist={...item('date-only-waist'),kind:'measurement',ownerConfirmed:true,measurement:{kind:'waist',unit:'in',value:32,date:'2026-02-08'}}
 const batch=<T extends {source:string}>(facts:T[],expectedEligible=1)=>({inventory:facts.map(f=>f.source),facts,expectedEligible,from:'2026-02-01',cutover:'2026-02-28'})
 const mobility={...item('stretch'),kind:'observation',date:'2026-02-09',confirmed:true,actual:{
   version:'actual-v1',exposure:'mobility',ordinal:1,originalKey:'hamstring-stretch',status:'completed',
   anchor:'chicago-noon',precision:'exact',context:'training',revision:1,
   interval:{metrics:[{metric:'duration',value:45,unit:'s'}],rpe:null}}}
 const input=batch([event,patch,extra,weight,waist,mobility])
 const run=(m:unknown,digest?:string)=>executePrivate(restricted,owner,m,digest)
 await assert.rejects(executePrivate(database,owner,input),/Unsafe/)
 await assert.rejects(executePrivate(restricted,other,input),reject(403))
 await assert.rejects(run(batch([{...event,sessionRevision:1} as typeof event])),/Stale/)
 await assert.rejects(run(batch([{...patch,entryRevision:0} as typeof patch])),/Original/)
 const overlapping={...mobility,...item('same-live'),date:'2026-02-02',independentOf:[sessionId],
   actual:{...mobility.actual,exposure:sessionId,originalKey:'standing-barbell-ohp'}}
 await assert.rejects(run(batch([overlapping])),/live overlap/)
 const preview=await run(input)
 assert.equal(preview.before.eligible,0)
 assert.equal(preview.after.eligible,1)
 assert.equal(preview.after.sessions[0].kind,'mixed')
 assert.equal(preview.after.exercises.find(e=>e.key==='hamstring-stretch')?.latest?.value,45)
 const old={exerciseKey:'standing-barbell-ohp',fromDate:'2026-02-02',toDate:'2026-02-02'}
 assert.equal((await read(principal,old)).records.length,1)
 await run(input,preview.digest)
 assert.equal((await read(principal,old)).records.length,0)
 const current=(await read(principal,{...old,fromDate:event.date,toDate:event.date})).records
 assert.equal(current.length,2)
 assert.equal(current[0].sourceReference,'corrected')
 assert.deepEqual(current[0].details.originalActual,original)
 assert.equal(current[0].timePrecision,'standardized_noon')
 assert.equal(strengthTrends(old.exerciseKey,current)[0].points.length,1)
 assert.equal((await read(principal,{...old,exactKey:true,fromDate:event.date,toDate:event.date})).records.length,0)
 const saved=await service.results(writer,sessionId)
 assert.equal(saved.eventCorrection?.modality,'mixed')
 assert.equal(saved.reviewedSets?.length,2)
 assert.deepEqual(saved.entries[0].value,original)
 assert.equal((await service.workout(writer,plannedSessionId!))?.snapshot?.exercises[0].sets,1)
 for(const m of [weight,waist]){
  const day=m.measurement.date
  const page=await read(principal,{category:'measurements',fromDate:day,toDate:day})
  assert.equal(page.records.length,1)
  assert.equal(page.records[0].timePrecision,'standardized_noon')
  assert.equal(page.records[0].sourceReference,m.source)
 }
 const chart=await readPerformance(principal,'four','body',()=>database,()=>new Date('2026-02-07T18:00Z'))
 assert.equal(chart.measurements.at(-1)?.review?.source,weight.source)
 assert.ok(chart.measurements.every(m=>m.kind==='weight'))
 const reverse=batch([{...event,...item('restore'),expectedRevision:1,reverse:true,date:undefined,modality:undefined},
   ...[extra,patch].map(f=>({...f,...item('undo'+f.ordinal),expectedRevision:1,actual:null}))],0)
 await run(reverse,(await run(reverse)).digest)
 assert.equal((await read(principal,old)).records.length,1)
 const {plannedSessionId:empty}=await publish()
 const {workout:started}=await write({operation:'start_workout',plannedSessionId:empty,expectedSessionRevision:0,expectedPrescriptionRevision:1})
 await db.query('UPDATE stunna.actual_sessions SET started_at=$1 WHERE id=$2',[originalAt,started!.id])
 const miss={...item('empty'),kind:'status',sessionId:started!.id,sessionRevision:1,expectedRevision:0,status:'missed'}
 const missed=batch([miss],0)
 await run(missed,(await run(missed)).digest)
 assert.equal((await service.workout(writer,empty!))?.historicalStatus,'missed')
 await write({operation:'log_workout',sessionId:started!.id,expectedSessionRevision:1,expectedItemRevision:0,
  item:{kind:'strength_set',setOrdinal:1,occurrenceId:started!.snapshot!.occurrences[0].id,actual:original}})
 assert.equal((await service.workout(writer,empty!))?.historicalStatus,undefined)
 await assert.rejects(run(batch([{...miss,...item('logged'),sessionRevision:2,expectedRevision:1} as typeof miss],0)),/Stale/)
 // Reproduce an effective review payload larger than the MCP cap in the real SQL reader.
 await db.query(`WITH reviews AS (
   INSERT INTO stunna.audit_events(id,athlete_id,actor_sub,operation,entity_type,entity_id,before_revision,after_revision,reason,source)
   SELECT gen_random_uuid(),athlete_id,actor_sub,operation,'review-set:'||$2::text||':'||n,entity_id,NULL,1,'Synthetic','api'
   FROM stunna.audit_events CROSS JOIN generate_series(3,402) n WHERE id=$1
   RETURNING id,athlete_id,entity_type)
   INSERT INTO stunna.write_requests(athlete_id,idempotency_key,request_hash,result)
   SELECT r.athlete_id,r.id,repeat('0',64),jsonb_build_object('review',(w.result->'review') ||
     jsonb_build_object('source',repeat('x',120),'ordinal',split_part(r.entity_type,':',3)::int))
   FROM reviews r JOIN stunna.write_requests w ON w.athlete_id=r.athlete_id AND w.idempotency_key=$1`,[extra.id,occurrenceId])
 const adapter=createMcpTrainingActuals(()=>service)
 const query={sessionId,limit:1,offset:0,history:false}
 const first=await adapter.read(principal,query)
 assert.equal(first.reviewedSets?.length,1)
 assert.equal(first.nextReviewOffset,1)
 assert.deepEqual(first.entries,saved.entries)
 assert.equal(first.nextOffset,saved.nextOffset)
 assert.equal((await adapter.read(principal,{...query,offset:50})).reviewedSets,undefined)
 const seen=[...first.reviewedSets!]
 let cursor:number|null|undefined=first.nextReviewOffset
 while(typeof cursor==='number'){
   const page=await adapter.read(principal,{...query,limit:25,reviewOffset:cursor})
   assert.ok(Buffer.byteLength(JSON.stringify(page))<=128*1024)
   assert.deepEqual(page.entries,saved.entries)
   assert.equal(page.nextOffset,saved.nextOffset)
   seen.push(...page.reviewedSets!)
   assert.ok(page.nextReviewOffset==null || page.nextReviewOffset>cursor)
   cursor=page.nextReviewOffset
 }
 assert.ok(Buffer.byteLength(JSON.stringify(seen))>128*1024)
 assert.deepEqual(seen.map(row=>row.ordinal),Array.from({length:400},(_,i)=>i+3))
 await db.exec('GRANT DELETE ON stunna.actual_sessions TO stunna_import')
 await assert.rejects(run(input),/Unexpected import privileges/)
})

test('picker filters canonical movements while exact and excluded histories remain independently readable', async () => {
  const {readPerformance}=await import('../lib/training/performance')
  const keys=['ohp','standing-ohp','standing-barbell-ohp','barbell-row-final','barbell-row',
    'barbell-front-squat','barbell-back-squat','barbell-flat-bench-press','rdl','indoor-row','barbell-hip-thrust']
  for(const key of keys){
    await db.query(`INSERT INTO stunna.exercise_benchmarks(id,athlete_id,exercise_key,performed_at,performance,source)
      SELECT $1,id,$2,'2026-01-15T18:00:00Z','{"reps":6}','synthetic' FROM stunna.athletes WHERE auth0_sub=$3`,
      [randomUUID(),key,owner])
  }
  const picker=await readPerformance(principal,'all','strength',()=>database)
  assert.deepEqual(picker.exercises.map(e=>e.key),
    ['bench-press','back-squat','front-squat','romanian-deadlift','standing-overhead-press','barbell-row'])
  const labels=async(exerciseKey:string,exactKey=false)=>(await read(principal,{
    exerciseKey,exactKey,fromDate:'2026-01-15',toDate:'2026-01-15'})).records.map(r=>r.label).sort()
  assert.deepEqual(await labels('standing-overhead-press'),keys.slice(0,3).sort())
  assert.deepEqual(await labels('ohp',true),['ohp'])
  assert.deepEqual(await labels('barbell-row'),['barbell-row','barbell-row-final'])
  assert.deepEqual(await labels('indoor-row'),['indoor-row'])
})

test('cardio inventory enforces subject and Garmin scope before private reads, omits non-actual benchmarks',async()=>{
 const {inventory}=await import('../lib/training/cardio/inventory')
 process.env.GARMIN_MCP_ENABLED='true'
 const input={startDate:'2026-10-01',endDate:'2026-10-31'}
 const allowed:TrainingPrincipal={...principal,healthScopes:['garmin.read']}
 let requests=0
 const providers={discover:async()=>{requests++;return {rows:[],reason:null}},fullFit:async()=>{throw Error()}}
 const read=(p:TrainingPrincipal)=>inventory(p,input,()=>database,providers)
 try{
 await assert.rejects(read(principal),reject(403))
 await assert.rejects(read({...allowed,subject:other}),reject(403))
 await assert.rejects(read({...allowed,scopes:[]}),reject(403))
 await assert.rejects(inventory(allowed,{...input,detailSession:randomUUID()},()=>database,providers))
 assert.equal(requests,0)
 const result=await read(allowed)
 assert.equal(requests,1)
 assert.deepEqual(result.imported,[])
 }finally{delete process.env.GARMIN_MCP_ENABLED}
})

test('a completed incline press appears once after a log retry and remains distinct from flat bench', async () => {
  const { readPerformance } = await import('../lib/training/performance')
  const { strengthTrends } = await import('../lib/training/performance-trends')
  const key = 'incline-barbell-press'
  const writer = { ...principal, scopes: ['training.read', 'training.write'] as const }
  const service = createTrainingService(database, () => new Date('2026-04-03T15:00Z'))
  const write = (v: object) => service.write(writer, { reason: 'Synthetic incline workout', idempotencyKey: randomUUID(), ...v })
  const { plannedSessionId } = await write({
    operation: 'publish_approved_workout', expectedPrescriptionRevision: 0,
    newPlan: { date: '2026-04-03', timeZone: 'America/Chicago', kind: 'strength', purpose: 'Normal' },
    title: 'Test', overview: null, approvalNote: 'Synthetic approval',
    exercises: [{ key, name: 'Incline Bench Press', equipment: 'Barbell', sets: 1, reps: 5,
      target: null, durationSeconds: null, restSeconds: null, notes: null }],
  })
  const { workout } = await write({ operation: 'start_workout', plannedSessionId,
    expectedSessionRevision: 0, expectedPrescriptionRevision: 1 })
  const sessionId = workout!.id
  const log = { operation: 'log_workout', sessionId, expectedSessionRevision: 1, expectedItemRevision: 0,
    idempotencyKey: randomUUID(), item: { kind: 'strength_set', setOrdinal: 1,
      occurrenceId: workout!.snapshot!.occurrences[0].id, actual: { source: 'user_reported', reps: 5,
        load: { value: 100, basis: 'total', unit: 'lb' }, rpe: 8, rpeScale: 'lifting-rpe-rir' } } }
  await write(log)
  await write(log)
  await write({ operation: 'complete_workout',sessionRpe:5, sessionId, expectedSessionRevision: 2 })
  const { records } = await read(principal, { exerciseKey: key })
  assert.equal(records.length, 1)
  await db.query("UPDATE stunna.actual_sessions SET started_at='2026-04-03T03:00Z',completed_at='2026-04-04T05:15Z' WHERE id=$1",[sessionId])
  const day = {fromDate:'2026-04-03',toDate:'2026-04-03'}
  const fresh = await read(principal, {...day,exerciseKey:key})
  assert.equal(fresh.records.length,1)
  assert.equal(fresh.records[0].timestamp,'2026-04-03T03:00:00.000Z')
  assert.equal(fresh.records[0].date,'2026-04-03')
  assert.equal((await read(principal,{exerciseKey:key,toDate:'2026-04-02'})).records.length,0)
  const [series] = strengthTrends(key, fresh.records)
  assert.equal(series.metric, 'estimate')
  assert.equal(series.points.length, 1)
  assert.ok(series.points[0].value > 117 && series.points[0].value < 118)
  const picker = await readPerformance(principal, 'all', 'strength', () => database)
  assert.deepEqual(picker.exercises.slice(0, 2).map(e => e.key), ['bench-press', key])
})

test('block review respects owner, approved revisions, local cutoff and the reviewed week across blocks', async () => {
  const {readBlockReview} = await import('../lib/training/block-review')
  const {readPerformance} = await import('../lib/training/performance')
  const {moveTrainingDate} = await import('../lib/training/context-models')
  const {rows:[a]} = await db.query<{id:string}>('SELECT id FROM stunna.athletes WHERE auth0_sub=$1',[owner])
  const start='2026-09-13', end='2026-10-24'
  const clock=()=>new Date('2026-10-25T04:59:00Z')
  const load=(id?:string)=>readBlockReview(principal,id,()=>database,clock)
  const add=async (date:string,stop:string)=>{
    const id=randomUUID()
    await db.query("INSERT INTO stunna.training_blocks(id,athlete_id,title,goal,starts_on,ends_on,source) VALUES($1,$2,'Test','Context',$3,$4,'manual')",[id,a.id,date,stop])
    return id
  }
  const revision=async (id:string,n:number,context:object)=>{
    await db.query("INSERT INTO stunna.block_context_revisions(athlete_id,block_id,revision,context,change_reason) VALUES($1,$2,$3,$4,'test')",[a.id,id,n,JSON.stringify(context)])
  }
  const id=await add(start,'2026-12-31')
  const initial={startsOn:start,endsOn:'2026-12-31',status:'active',plan:{title:'Training'}}
  await revision(id,1,{strategy:initial,action:'open'})
  assert.equal((await load(id))?.detail?.through,end)
  await revision(id,2,{strategy:{...initial,assessment:'Checkpoint'},action:'assess'})
  await revision(id,3,{strategy:{...initial,endsOn:end,status:'closed',aar:'Complete'},action:'close'})
  for(let i=1;i<=6;i++){
    const day=moveTrainingDate(start,i*7)
    const week=await add(day,moveTrainingDate(day,6))
    await revision(week,1,{strategicBlockId:i===6?randomUUID():id,coachingHandoff:{
      reviewedWeekStartsOn:moveTrainingDate(day,-7),assessment:'Review '+i,
      observations:[],approvedDecisions:[],pendingIdeas:[],constraintsAndIntent:[],questionsOrEvidenceGaps:[],
    }})
  }
  const detail=(await load(id))?.detail
  assert.ok(detail)
  assert.equal(detail.block.revision,3)
  assert.equal(detail.today,end)
  assert.equal(detail.assessments[0].assessment,'Checkpoint')
  assert.equal(detail.reviews.length,6)
  assert.equal(detail.reviews[0].handoff.assessment,'Review 6')
  assert.ok(detail.weeks.find(w=>w.number===6)?.counts.get('strength')?.completed)
  assert.ok((await load())?.previous.some(b=>b.id===id))
  const {rows:[foreign]}=await db.query<{id:string}>("SELECT id FROM stunna.athletes WHERE auth0_sub=$1",[other])
  const hidden=randomUUID()
  await db.query("INSERT INTO stunna.training_blocks(id,athlete_id,title,goal,starts_on,ends_on,source) VALUES($1,$2,'Private','Private',$3,$4,'manual')",[hidden,foreign.id,start,end])
  await db.query("INSERT INTO stunna.block_context_revisions(athlete_id,block_id,revision,context,change_reason) VALUES($1,$2,1,$3,'Test')",[foreign.id,hidden,JSON.stringify({strategy:initial})])
  assert.equal(await load(hidden),null)
  assert.equal(await load('malformed'),null)
  await assert.rejects(readBlockReview({...principal,scopes:[]},id,()=>database),reject(403))
  const body=await readPerformance(principal,'all','body',()=>database,clock,{start:'2026-10-02',end:'2026-10-14'})
  assert.ok(body.prior?.some(m=>m.kind==='weight'))
  assert.ok(body.measurements.every(m=>new Date(m.measured_at)<new Date('2026-10-15T05:00:00Z')))
})

test('execution separates moved completions, rest, future work and extra actuals',async()=>{
  const {execution}=await import('../lib/training/block-review')
  const planned='2026-02-01', done='2026-02-08'
  const session={planned,done,kind:'run',actualKind:'run',purpose:'Training',imported:false,exercises:null}
  const weeks=execution([session,{...session,planned:done,imported:true,actualKind:'bike'},
    {...session,done:null,kind:'other',purpose:'Rest day'},
    {...session,planned:'2026-02-10',done:null},
    {...session,planned:'2026-02-19',done:'2026-02-19'}],planned,'2026-02-14',done)
  assert.equal(weeks.length,2)
  assert.deepEqual(weeks[0].counts.get('run'),{planned:0,completed:1,future:1,extra:0})
  assert.equal(weeks[0].counts.get('bike')?.extra,1)
  assert.equal(weeks[1].counts.get('run')?.planned,1)
  assert.deepEqual(weeks[1].rest,[planned])
})

test('midnight finish and late start stay in the prescribed week across history, block and cardio',async()=>{
  const {readCardio}=await import('../lib/training/cardio/read')
  const {readBlockReview}=await import('../lib/training/block-review')
  const {rows:[a]}=await db.query<{id:string}>('SELECT id FROM stunna.athletes WHERE auth0_sub=$1',[owner])
  const block=randomUUID(), day='2026-08-01'
  const strategy={startsOn:'2026-07-26',endsOn:'2026-08-08',status:'active',plan:{title:'Test'}}
  await db.query("INSERT INTO stunna.training_blocks(id,athlete_id,title,goal,starts_on,ends_on,source) VALUES($1,$2,'Test','Dates',$3,$4,'manual')",[block,a.id,strategy.startsOn,strategy.endsOn])
  await db.query("INSERT INTO stunna.block_context_revisions(athlete_id,block_id,revision,context,change_reason) VALUES($1,$2,1,$3,'Test')",[a.id,block,JSON.stringify({strategy,action:'open'})])
  for(const [kind,start,end] of [['run','04:30','05:15'],['strength','12:00','13:00']]){
    const id=randomUUID(),plan=randomUUID()
    const at=(time:string)=>'2026-08-02T'+time+':00.000Z'
    await db.query("INSERT INTO stunna.planned_sessions(id,athlete_id,block_id,scheduled_at,time_zone,kind,purpose,source) VALUES($1,$2,$3,'2026-08-02T06:00Z','America/Los_Angeles',$4,'Test','manual')",[plan,a.id,block,kind])
    await db.query("INSERT INTO stunna.actual_sessions(id,athlete_id,planned_session_id,started_at,completed_at,status,notes,rpe,source) VALUES($1,$2,$3,$4,$5,'completed','Test',7,'manual')",[id,a.id,plan,at(start),at(end)])
    const history=await read(principal,{category:'workouts',fromDate:day,toDate:day})
    const row=history.records.find(r=>r.id===id)!
    assert.equal(row.date,day)
    assert.equal(row.timestamp,at(start))
    assert.equal(row.details.completedAt,at(end))
  }
  const clock=()=>new Date('2026-08-03T12:00Z')
  const detail=(await readBlockReview(principal,block,()=>database,clock))!.detail!
  assert.deepEqual(detail.weeks.map(w=>w.number),[1])
  for(const kind of ['run','strength']) assert.equal(detail.weeks[0].counts.get(kind)?.completed,1)
  process.env.GARMIN_MCP_ENABLED='true'
  try {
    const result=await readCardio({...principal,healthScopes:['garmin.read']},{sport:'run',range:'four'},()=>database,clock,undefined,day)
    assert.equal(result.rows.filter(r=>r.date===day).length,1)
  } finally {delete process.env.GARMIN_MCP_ENABLED}
})
