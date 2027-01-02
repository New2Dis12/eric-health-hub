import { createTrainingHistoryReader } from "../lib/training/history"
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createEricHealthMcpServer } from '../lib/mcp-server'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { migrate } from '../scripts/migrations'
import { createTrainingService } from '../lib/training/service'
import { createTrainingContextReader } from '../lib/training/context'
import { createMcpTrainingActuals } from '../lib/training/mcp-actuals'
import { createMcpTrainingPublisher } from '../lib/training/mcp-publishing'
import type { TrainingDatabase, Queryable } from '../lib/training/database'
import type { TrainingPrincipal } from '../lib/training/auth'
import { ApiError } from '../lib/private-api'
import { commandSchema, weeklyIntentFields } from '../lib/training/models'
import { readFile } from 'node:fs/promises'

const db = new PGlite()
const subject = 'auth0|synthetic-jit-owner'
const owner: TrainingPrincipal = { subject, scopes: ['training.read','training.write'], source: 'api' }
const readOnly: TrainingPrincipal = { ...owner, scopes: ['training.read'] }
const other: TrainingPrincipal = { ...owner, subject: 'auth0|synthetic-jit-other' }
const database: TrainingDatabase = { transaction: (identity, work) => db.transaction(async tx => {
  await tx.exec('SET LOCAL ROLE stunna_runtime')
  await tx.query("SELECT set_config('stunna.subject',$1,true)", [identity])
  return work(tx as Queryable)
}) }
let publishNow = new Date('2026-11-09T16:00:00Z')
const service = createTrainingService(database, () => publishNow)
const read = createTrainingContextReader(() => database, () => new Date('2026-11-09T16:00:00Z'))
const publisher = createMcpTrainingPublisher(() => service)
const request = (command: Record<string, unknown>) => ({ idempotencyKey: randomUUID(), reason: 'Synthetic owner approval test', ...command })
const asMcp = ({ operation: _operation, ...rest }: Record<string, unknown>) => rest
const overview = { rationale: 'Synthetic targeted adaptation', expectedDurationMinutes: { min: 30, max: 50 }, rpe: { min: 5, max: 7 } }
const strength = [
  { key: 'squat', name: 'Squat', sets: 3, reps: 5, durationSeconds: null, target: { value: 40, unit: 'kg' }, restSeconds: 120, notes: 'Synthetic strength example', loadBasis: 'total' },
  { key: 'row', name: 'Row', sets: 2, reps: 8, durationSeconds: null, target: { value: 20, unit: 'kg' }, restSeconds: 60, notes: null, loadBasis: 'per_hand' },
]
const run = [{ key: 'run-intervals', name: 'Intervals', sets: null, reps: null, durationSeconds: 1800, target: null, restSeconds: null, notes: 'Synthetic intervals', intervalBlocks: [{ repeat: 3, segments: [
  { phase: 'work', modality: 'run', label: 'Work', durationSeconds: 120, targets: [{ metric: 'pace', unit: 'sec/km', range: { min: 300, max: 360 } }], rpe: { min: 6, max: 8 } },
  { phase: 'recovery', modality: 'run', label: 'Recover', durationSeconds: 90, targets: [], rpe: null },
] }] }]
const status = (code: number) => (error: unknown) => error instanceof ApiError && error.status === code
let tuesday = ''
let thursday = ''
let blockId = ''

before(async () => {
  process.env.STUNNA_ENABLED = 'true'
  process.env.AUTH0_ALLOWED_SUB = subject
  await db.transaction(tx => migrate({ query: async (sql, params) => params ? tx.query(sql, params) : (await tx.exec(sql)).at(-1) ?? { rows: [] } } as Queryable, 'up'))
  await db.exec('CREATE ROLE stunna_runtime')
  await db.exec(await readFile(new URL('../db/runtime-grants.sql', import.meta.url), 'utf8'))
})
after(() => db.close())

test('weekly intent is date-only, not executable until owner-approved details publish; app and MCP agree', async () => {
  const intent = request({ operation: 'save_weekly_intent', weekStartsOn: '2026-11-09', timeZone: 'America/Chicago',
    title: 'Synthetic week', focus: 'Aerobic foundation and strength', days: [
      { date: '2026-11-10', kind: 'strength', purpose: 'Strength focus, details pending' },
      { date: '2026-11-12', kind: 'run', purpose: 'Run focus, details pending' },
    ] })
  const validated = weeklyIntentFields.safeParse(asMcp(intent))
  assert.ok(validated.success, JSON.stringify(validated.error?.issues))
  const result = await publisher.week(owner, asMcp(intent) as never)
  assert.equal(result.plannedSessionIds?.length, 2)
  blockId = result.blockId!
  tuesday = result.plannedSessionIds![0]
  thursday = result.plannedSessionIds![1]
  assert.deepEqual(await publisher.week(owner, asMcp(intent) as never), result, 'exact retries must reuse original receipts')
  const beforePublish = await read(owner, { date: '2026-11-10' })
  assert.equal(beforePublish.dateOnlyWorkouts[0].prescription, null)
  assert.equal(beforePublish.dateOnlyWorkouts[0].scheduledAt, null)
  assert.equal(beforePublish.dateOnlyWorkouts[0].trainingDate, '2026-11-10')
  assert.equal(beforePublish.calendar.find(x => x.date === '2026-11-12')?.workoutCount, 1)
  await assert.rejects(service.write(owner, request({ operation: 'start_workout', plannedSessionId: tuesday,
    expectedPrescriptionRevision: 1, expectedSessionRevision: 0 })), status(404))
  const approved = request({ operation: 'publish_approved_workout', plannedSessionId: tuesday,
    expectedPrescriptionRevision: 0, title: 'Synthetic Tuesday strength', overview, exercises: strength,
    approvalNote: 'Owner explicitly approved the exact Tuesday prescription in synthetic conversation' })
  const first = await publisher.publish(owner, asMcp(approved) as never)
  assert.equal(first.prescriptionRevision, 1)
  assert.deepEqual(await publisher.publish(owner, asMcp(approved) as never), first)
  const inApp = await read({ ...owner, source: 'browser' }, { date: '2026-11-10' })
  const inMcp = await read(owner, { date: '2026-11-10' })
  assert.deepEqual(inApp, inMcp)
  assert.deepEqual(inMcp.dateOnlyWorkouts[0].prescription?.exercises.map(x => x.key), ['squat', 'row'])
  assert.equal(inMcp.dateOnlyWorkouts[0].prescription?.exercises[0].target?.unit, 'kg')
  assert.equal(inMcp.dateOnlyWorkouts[0].prescription?.approvalNote, 'Owner explicitly approved the exact Tuesday prescription in synthetic conversation')
  assert.equal(inMcp.dateOnlyWorkouts[0].scheduledAt, null)
  assert.equal((await read(owner, { date: '2026-11-12' })).dateOnlyWorkouts[0].prescription, null)
  const runApproved = request({ operation: 'publish_approved_workout', plannedSessionId: thursday,
    expectedPrescriptionRevision: 0, title: 'Synthetic Thursday run', overview, exercises: run,
    approvalNote: 'Owner explicitly approved the exact Thursday prescription in synthetic conversation' })
  await assert.rejects(publisher.publish(owner, asMcp(runApproved) as never), status(400),
    'an existing Thursday placeholder cannot receive detail on Monday')
  publishNow = new Date('2026-11-12T15:00:00Z')
  const thursdayResult = await publisher.publish(owner, asMcp(runApproved) as never)
  assert.equal(thursdayResult.prescriptionRevision, 1)
  const thursdayDay = await read(owner, { date: '2026-11-12' })
  assert.equal(thursdayDay.dateOnlyWorkouts[0].prescription?.exercises[0].intervalBlocks?.[0].segments[0].targets[0].unit, 'sec/km')
  assert.equal(thursdayDay.dateOnlyWorkouts[0].scheduledAt, null)
})

test('approved revisions append immutably; stale revisions conflict and started sessions stay pinned', async () => {
  const start = await service.write(owner, request({ operation: 'start_workout', plannedSessionId: tuesday,
    expectedPrescriptionRevision: 1, expectedSessionRevision: 0 }))
  assert.equal(start.workout?.prescriptionRevision, 1)
  const changed = request({ operation: 'publish_approved_workout', plannedSessionId: tuesday,
    expectedPrescriptionRevision: 1, title: 'Synthetic revised Tuesday', overview,
    exercises: [{ ...strength[0], reps: 6 }, strength[1]],
    approvalNote: 'Owner explicitly approved the revised exact Tuesday prescription in synthetic conversation' })
  const published = await publisher.publish(owner, asMcp(changed) as never)
  assert.equal(published.prescriptionRevision, 2)
  await assert.rejects(publisher.publish(owner, asMcp({ ...changed, idempotencyKey: randomUUID() }) as never), status(409))
  await assert.rejects(publisher.publish(owner, asMcp({ ...changed, title: 'Reused key' }) as never), status(409))
  assert.equal((await service.workout(owner, tuesday))?.prescriptionRevision, 1)
  assert.equal((await service.workout(owner, tuesday))?.snapshot?.exercises[0].reps, 5)
  assert.equal((await read(owner, { date: '2026-11-10' })).dateOnlyWorkouts[0].prescription?.revision, 2)
  const versions = await database.transaction(subject, async tx => tx.query<{ revision:number; approval_note:string }>(
    'SELECT revision,approval_note FROM stunna.prescription_revisions WHERE planned_session_id=$1 ORDER BY revision', [tuesday]))
  assert.deepEqual(versions.rows.map(x => x.revision), [1, 2])
  assert.ok(versions.rows.every(x => x.approval_note.includes('Owner explicitly approved')))
})

test('scope, subject, ownership, validation and RLS reject unauthorized or phantom publication', async () => {
  const command = request({ operation: 'publish_approved_workout', plannedSessionId: thursday,
    expectedPrescriptionRevision: 1, title: 'Synthetic unauthorized', overview, exercises: run,
    approvalNote: 'Synthetic explicit approval note for authorization validation' })
  await assert.rejects(publisher.publish(readOnly, asMcp(command) as never), status(403))
  await assert.rejects(publisher.publish(other, asMcp(command) as never), status(403))
  await assert.rejects(publisher.publish(owner, asMcp({ ...command, exercises: [{ ...strength[0], target: { value: 10, unit: 'lbs' } }] }) as never), status(400))
  await assert.rejects(publisher.publish(owner, asMcp({ ...command, exercises: [{ ...run[0], targets: [{ metric: 'resistance', unit: '%', range: { min: 10, max: 20 } }] }] }) as never), status(400))
  await assert.rejects(publisher.publish(owner, asMcp({ ...command, approvalNote: '' }) as never), status(400))
  await database.transaction(other.subject, async tx => {
    const rows = await tx.query('SELECT revision FROM stunna.prescription_revisions WHERE planned_session_id=$1', [thursday])
    assert.equal(rows.rows.length, 0)
    await assert.rejects(tx.query('UPDATE stunna.prescription_revisions SET title=$1 WHERE planned_session_id=$2', ['Tamper', thursday]))
  })
  assert.equal((await read(owner, { date: '2026-11-12' })).dateOnlyWorkouts[0].prescription?.revision, 1)
})

test('minimal single-day owner-approved publication works without weekly plan', async () => {
  publishNow = new Date('2026-11-12T15:00:00Z')
  const result = await publisher.publish(owner, asMcp(request({ operation: 'publish_approved_workout',
    newPlan: { date: '2026-11-13', timeZone: 'America/Chicago', kind: 'run', purpose: 'Synthetic one-day plan' },
    expectedPrescriptionRevision: 0, title: 'Synthetic Friday easy run', overview, exercises: run,
    approvalNote: 'Owner explicitly approved exact Friday synthetic workout in conversation' })) as never)
  assert.equal(result.prescriptionRevision, 1)
  assert.equal((await read(owner, { date: '2026-11-13' })).dateOnlyWorkouts[0].prescription?.title, 'Synthetic Friday easy run')
  assert.ok(blockId)
  publishNow = new Date('2026-11-10T15:00:00Z')
  const sameDay = await publisher.publish(owner, asMcp(request({ operation: 'publish_approved_workout',
    newPlan: { blockId, date: '2026-11-10', timeZone: 'America/Chicago', kind: 'run', purpose: 'Synthetic second Tuesday modality' },
    expectedPrescriptionRevision: 0, title: 'Synthetic Tuesday run', overview, exercises: run,
    approvalNote: 'Owner explicitly approved independent Tuesday synthetic run in conversation' })) as never)
  assert.equal(sameDay.prescriptionRevision, 1)
  const sibling = (await service.workout(owner,tuesday))!
  const untouched = await service.results(owner,sibling.id)
  const started = await service.write(owner,request({operation:'start_workout',plannedSessionId:sameDay.plannedSessionId,
    expectedPrescriptionRevision:1,expectedSessionRevision:0}))
  const cardio = started.workout!
  assert.notEqual(cardio.id,sibling.id)
  const logged = await service.write(owner,request({operation:'log_workout',sessionId:cardio.id,
    expectedSessionRevision:cardio.revision,expectedItemRevision:0,item:{kind:'workout_note',notes:'Independent run'}}))
  await service.write(owner,request({operation:'complete_workout',sessionRpe:5,sessionId:cardio.id,expectedSessionRevision:logged.sessionRevision}))
  assert.equal((await service.results(owner,cardio.id)).status,'completed')
  assert.equal((await service.results(owner,cardio.id)).notes,'Independent run')
  assert.deepEqual(await service.workout(owner,tuesday),sibling)
  assert.deepEqual(await service.results(owner,sibling.id),untouched)
  const tuesdayDay = await read(owner, { date: '2026-11-10' })
  assert.equal(tuesdayDay.dateOnlyWorkouts.length, 2)
  assert.deepEqual(new Set(tuesdayDay.dateOnlyWorkouts.map(x => x.kind)), new Set(['strength','run']))
  assert.equal((await service.workout(owner, tuesday))?.snapshot?.exercises[0].reps, 5)
})

test('failed audit rolls back approval and idempotency; concurrent approvals require a fresh revision', async () => {
  const approval = request({ operation: 'publish_approved_workout', plannedSessionId: thursday,
    expectedPrescriptionRevision: 1, title: 'Synthetic revised Thursday run', overview, exercises: run,
    approvalNote: 'Owner explicitly approved revised Thursday synthetic intervals in conversation' })
  const failing = createTrainingService({ transaction: (identity, work) => db.transaction(async tx => {
    await tx.exec('SET LOCAL ROLE stunna_runtime')
    await tx.query("SELECT set_config('stunna.subject',$1,true)", [identity])
    return work({ query: async (sql, params) => {
      if (sql.includes('INSERT INTO stunna.audit_events')) throw new Error('Synthetic audit storage failure')
      return tx.query(sql, params)
    } } as Queryable)
  }) })
  await assert.rejects(failing.write(owner, approval), /Synthetic audit storage failure/)
  assert.equal((await read(owner, { date: '2026-11-12' })).dateOnlyWorkouts[0].prescription?.revision, 1)
  const succeeded = await publisher.publish(owner, asMcp(approval) as never)
  assert.equal(succeeded.prescriptionRevision, 2)
  const next = (name: string) => request({ operation: 'publish_approved_workout', plannedSessionId: thursday,
    expectedPrescriptionRevision: 2, title: name, overview, exercises: run,
    approvalNote: 'Owner explicitly approved exact concurrent synthetic workout for testing' })
  const attempts = await Promise.allSettled([
    publisher.publish(owner, asMcp(next('Synthetic concurrent A')) as never),
    publisher.publish(owner, asMcp(next('Synthetic concurrent B')) as never),
  ])
  assert.equal(attempts.filter(x => x.status === 'fulfilled').length, 1)
  assert.equal(attempts.filter(x => x.status === 'rejected' && status(409)(x.reason)).length, 1)
  assert.equal((await read(owner, { date: '2026-11-12' })).dateOnlyWorkouts[0].prescription?.revision, 3)
  const audits = await database.transaction(subject, tx => tx.query<{n:number}>(
    "SELECT count(*)::int AS n FROM stunna.audit_events WHERE operation='publish_approved_workout' AND entity_id=$1", [thursday]))
  assert.equal(audits.rows[0].n, 3)
})

test('shared HTTP/service command validation retains week and single-plan refinements', async () => {
  const week = request({ operation: 'save_weekly_intent', weekStartsOn: '2026-11-10', timeZone: 'America/Chicago',
    title: 'Synthetic invalid week', focus: 'Aerobic', days: [{ date: '2026-11-10', kind: 'run', purpose: 'Run' }] })
  assert.equal(commandSchema.safeParse(week).success, false, 'Tuesday is not a valid week start')
  await assert.rejects(service.write(owner, week), status(400))
  const outOfWeek = { ...week, weekStartsOn: '2026-11-09',
    days: [{ date: '2026-11-17', kind: 'run', purpose: 'Outside selected week' }] }
  assert.equal(commandSchema.safeParse(outOfWeek).success, false)
  await assert.rejects(service.write(owner, outOfWeek), status(400))
  const ambiguous = request({ operation: 'publish_approved_workout', plannedSessionId: tuesday,
    newPlan: { date: '2026-11-10', timeZone: 'America/Chicago', kind: 'run', purpose: 'Ambiguous' },
    expectedPrescriptionRevision: 2, title: 'Synthetic ambiguous', overview, exercises: run,
    approvalNote: 'Owner explicitly approved exact synthetic workout in conversation' })
  assert.equal(commandSchema.safeParse(ambiguous).success, false)
  await assert.rejects(service.write(owner, ambiguous), status(400))
})

test('initial publication is restricted to athlete-local day before/day of, with truthful null overview', async () => {
  publishNow = new Date('2026-11-09T15:00:00Z')
  const make = (date: string, extra: Record<string, unknown> = {}) => request({
    operation: 'publish_approved_workout',
    newPlan: { date, timeZone: 'America/Chicago', kind: 'run', purpose: 'Synthetic day-specific run' },
    expectedPrescriptionRevision: 0, title: 'Synthetic day-specific run', overview: null, exercises: run,
    approvalNote: 'Owner explicitly approved exact synthetic workout in conversation', ...extra,
  })
  await assert.rejects(publisher.publish(owner, asMcp(make('2026-11-13')) as never), status(400))
  await assert.rejects(publisher.publish(owner, asMcp(make('2026-11-08')) as never), status(400))
  const countBefore = await database.transaction(subject, async tx =>
    tx.query<{n:number}>("SELECT count(*)::int AS n FROM stunna.planned_sessions WHERE purpose='Synthetic day-specific run'"))
  assert.equal(countBefore.rows[0].n, 0, 'failed publication must roll back new plan')
  const valid = await publisher.publish(owner, asMcp(make('2026-11-10')) as never)
  assert.equal(valid.prescriptionRevision, 1)
  const saved = (await read(owner, { date: '2026-11-10' })).dateOnlyWorkouts.find(w => w.id === valid.plannedSessionId)
  assert.equal(saved?.prescription?.overview, null, 'SQL NULL overview must round-trip')
  const stored = await database.transaction(subject, async tx =>
    tx.query<{overview: unknown}>('SELECT overview FROM stunna.prescription_revisions WHERE planned_session_id=$1', [valid.plannedSessionId]))
  assert.equal(stored.rows[0].overview, null)
})

test('date-only PostgreSQL values remain calendar dates on positive-offset Node hosts', async () => {
  // pg DATE (OID 1082) normally becomes host-local midnight. Auckland therefore
  // exposes the old one-day-shift bug when callers use toISOString().slice(0, 10).
  const { execFileSync } = await import('node:child_process')
  const parsedAsUtcDay = execFileSync(process.execPath, ['-e',
    "const pg = require('pg'); const d = pg.types.getTypeParser(1082, 'text')('2026-11-12'); process.stdout.write(d.toISOString().slice(0, 10))",
  ], { encoding: 'utf8', env: { ...process.env, TZ: 'Pacific/Auckland' } })
  assert.equal(parsedAsUtcDay, '2026-11-11', 'regression fixture must exercise the real pg DATE parser')

  const observedQueries: string[] = []
  const tracedDatabase: TrainingDatabase = {
    transaction: (identity, work) => database.transaction(identity, tx => work({
      query: (sql, params) => {
        observedQueries.push(sql)
        return tx.query(sql, params)
      },
    } as Queryable)),
  }
  const originalTimeZone = process.env.TZ
  process.env.TZ = 'Pacific/Auckland'
  try {
    const serviceInAuckland = createTrainingService(tracedDatabase, () => new Date('2026-11-12T15:00:00Z'))
    const contextInAuckland = createTrainingContextReader(() => tracedDatabase, () => new Date('2026-11-12T15:00:00Z'))
    const result = await serviceInAuckland.write(owner, request({
      operation: 'publish_approved_workout',
      newPlan: { date: '2026-11-12', timeZone: 'America/Chicago', kind: 'run', purpose: 'Synthetic timezone regression' },
      expectedPrescriptionRevision: 0,
      title: 'Synthetic same-day date-only run',
      overview: null,
      exercises: run,
      approvalNote: 'Owner explicitly approved the exact synthetic timezone regression workout',
    }))
    assert.equal(result.prescriptionRevision, 1, 'same-day publishing must not shift to the previous day')
    const day = await contextInAuckland(owner, { date: '2026-11-12' })
    const workout = day.dateOnlyWorkouts.find(item => item.id === result.plannedSessionId)
    assert.equal(workout?.trainingDate, '2026-11-12')
    assert.equal(workout?.scheduledAt, null)
    assert.ok(observedQueries.some(sql => sql.includes('SELECT kind, planned_on::text AS planned_on')),
      'publishing must project PostgreSQL DATE as text before pg parsing')
    assert.ok(observedQueries.some(sql => sql.includes('p.planned_on::text AS planned_on')),
      'context must project PostgreSQL DATE as text before pg parsing')
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }
})

test('one published movement keeps its pinned set prescriptions and independent actual revisions', async t=>{
  publishNow=new Date('2026-11-10T15:00:00Z')
  const workingSets=[
    {ordinal:1,reps:12,target:{value:0,unit:'lb'},restSeconds:0},
    {ordinal:2,reps:10,target:{value:15,unit:'lb'},restSeconds:60,rpe:{min:6,max:7}},
    {ordinal:3,repsRange:{min:7,max:8},target:{value:10,unit:'kg'},rpe:{min:7,max:8}},
  ]
  const movement={...strength[0],reps:null,restSeconds:null,target:null,workingSets}
  const proposal={expectedPrescriptionRevision:0,newPlan:{blockId,date:'2026-11-11',timeZone:'UTC',kind:'strength',purpose:'Synthetic variable sets'},
    title:'Synthetic variable prescription',overview,exercises:[movement,strength[1]],approvalNote:'Synthetic owner approved these exact ordered sets'}
  const publish=(changes:Record<string,unknown>)=>publisher.publish(owner,asMcp(request({...proposal,...changes})) as never)
  for(const bad of [{sets:2},{reps:8},{workingSets:[...workingSets].reverse()},{workingSets:[workingSets[0],workingSets[0],workingSets[2]]},
    {workingSets:[{...workingSets[0],repsRange:{min:5,max:8}},...workingSets.slice(1)]},
    {workingSets:[{...workingSets[0],target:{value:1,unit:'mph'}},...workingSets.slice(1)]},
    {loadBasis:undefined},{workingSets:[{ordinal:1,restSeconds:-1},...workingSets.slice(1)]}])
    await assert.rejects(publish({exercises:[{...movement,...bad}]}),status(400))
  await assert.rejects(publish({exercises:[movement,movement]}),status(400))
  const mcp=createEricHealthMcpServer(false,{canReadOura:false,trainingPrincipal:owner,publishingAdapter:publisher,
    actualsAdapter:createMcpTrainingActuals(()=>service)})
  const client=new Client({name:'synthetic-variable-sets',version:'1'})
  const [local,remote]=InMemoryTransport.createLinkedPair()
  await mcp.connect(remote);await client.connect(local)
  t.after(async()=>{await client.close();await mcp.close()})
  const tool=(await client.listTools()).tools.find(t=>t.name==='publish_approved_workout')!
  assert.match(JSON.stringify(tool.inputSchema),/workingSets/)
  const published=await client.callTool({name:tool.name,arguments:request(proposal)})
  assert.ok(!published.isError)
  const id=(published.structuredContent as {plannedSessionId:string}).plannedSessionId
  for(const source of ['api','browser'] as const){
    const day=await read({...owner,source},{date:'2026-11-11'})
    assert.deepEqual(day.dateOnlyWorkouts.find(w=>w.id===id)?.prescription?.exercises[0].workingSets,workingSets)
  }
  const {workout}=await service.write(owner,request({operation:'start_workout',plannedSessionId:id,expectedPrescriptionRevision:1,expectedSessionRevision:0}))
  const pinned=workout!.snapshot!
  assert.deepEqual(pinned.exercises[0].workingSets,workingSets)
  assert.deepEqual(pinned.occurrences.map(o=>o.key),['squat','row'])
  const split=[{...strength[0],key:'squat-first'},{...strength[0],key:'squat-second'}]
  await publish({newPlan:undefined,plannedSessionId:id,expectedPrescriptionRevision:1,exercises:split})
  assert.deepEqual((await service.workout(owner,id))?.snapshot,pinned)
  assert.deepEqual((await read(owner,{date:'2026-11-11'})).dateOnlyWorkouts.find(w=>w.id===id)?.prescription?.exercises.map(e=>e.key),split.map(e=>e.key))
  let revision=workout!.revision
  for(const [ordinal,itemRevision,reps] of [[1,0,11],[2,0,9],[1,1,12]]){
    const result=await service.write(owner,request({operation:'log_workout',sessionId:workout!.id,
      expectedSessionRevision:revision,expectedItemRevision:itemRevision,item:{kind:'strength_set',occurrenceId:pinned.occurrences[0].id,
      setOrdinal:ordinal,actual:{reps,load:null,rpe:null,source:'user_reported'}}}))
    revision=result.sessionRevision!
  }
  await service.write(owner,request({operation:'complete_workout',sessionRpe:5,sessionId:workout!.id,expectedSessionRevision:revision}))
  const results=await service.results(owner,workout!.id)
  const history=await createMcpTrainingActuals(()=>service).read(owner,{sessionId:workout!.id,history:true,offset:0,limit:25})
  assert.deepEqual(history.workingSetPrescriptions,[{occurrenceId:pinned.occurrences[0].id,exerciseKey:movement.key,
    name:movement.name,loadBasis:movement.loadBasis,workingSets}])
  assert.equal(history.prescriptionRevision,1)
  assert.deepEqual(history.exercisePrescriptions?.map(e=>e.exerciseKey),['squat','row'])
  assert.equal(history.exercisePrescriptions?.[0].occurrenceId,history.workingSetPrescriptions![0].occurrenceId)
  assert.ok(Buffer.byteLength(JSON.stringify(history))<128*1024)
  assert.deepEqual(history.entries.map(e=>e.set_ordinal),[1,2,1])
  const wire=await client.callTool({name:'get_saved_workout_results',arguments:{plannedSessionId:id,history:true}})
  assert.deepEqual((wire.structuredContent as typeof history).workingSetPrescriptions,history.workingSetPrescriptions)
  assert.deepEqual(results.entries.map(e=>[e.set_ordinal,e.revision]),[[2,1],[1,2]])
  assert.deepEqual((await service.workout(owner,id))?.snapshot,pinned)
})

test('approved handoff survives a fresh rest-day and history read; replay and rejection are atomic',async()=>{
  const handoff={reviewedWeekStartsOn:'2026-11-16',observations:['Synthetic session completed'],assessment:'Technique is consistent',
    constraintsAndIntent:['Use available equipment'],approvedDecisions:[{nextExposure:'Synthetic press',action:'hold',rationale:'Verify repeatability'}],
    pendingIdeas:['Consider a different assistance movement'],questionsOrEvidenceGaps:['No follow-up rating'],
    evidenceReferences:['session:synthetic-review-1']}
  const methodology={weeklyStructure:[],progressionRules:[],sourceReferences:[],coachingHandoff:handoff}
  const intent=request({weekStartsOn:'2026-11-23',timeZone:'America/Chicago',title:'Synthetic handoff week',focus:'Repeatability',
    days:[{date:'2026-11-24',kind:'strength',purpose:'High level only'}],methodology})
  const saved=await publisher.week(owner,intent as never)
  assert.deepEqual(await publisher.week(owner,intent as never),saved)
  const fresh=createTrainingContextReader(()=>database)
  const rest=await fresh(readOnly,{date:'2026-11-23'})
  assert.equal(rest.workouts.length+rest.dateOnlyWorkouts.length,0)
  assert.deepEqual(rest.weeklyHandoffs,[{blockId:saved.blockId,weekStartsOn:'2026-11-23',revision:1,coachingHandoff:handoff}])
  const scheduled=await fresh(readOnly,{date:'2026-11-24'})
  assert.deepEqual(scheduled.dateOnlyWorkouts[0].block.methodology?.coachingHandoff,handoff)
  const history=createTrainingHistoryReader(()=>database)
  const blocks=await history(readOnly,{category:'blocks',fromDate:'2026-11-23',toDate:'2026-11-29'})
  assert.equal(blocks.records.length,1)
  assert.equal(blocks.records[0].details.hasCoachingHandoff,true)
  assert.deepEqual(blocks.records[0].details.methodology,methodology)
  const olderBlocks=await history(readOnly,{category:'blocks',fromDate:'2026-11-09',toDate:'2026-11-09'})
  assert.ok(olderBlocks.records.every(record=>record.details.hasCoachingHandoff===false))
  assert.deepEqual((await fresh(readOnly,{date:'2026-11-09'})).weeklyHandoffs,[])
  await assert.rejects(publisher.week(readOnly,intent as never),status(403))
  await assert.rejects(fresh(other,{date:'2026-11-23'}),status(403))
  const invalid={...methodology,coachingHandoff:{...handoff,reviewedWeekStartsOn:'2026-11-23'}}
  await assert.rejects(publisher.week(owner,{...intent,idempotencyKey:randomUUID(),methodology:invalid} as never),status(400))
  const oversized={...methodology,progressionRules:Array(12).fill('界'.repeat(400))}
  await assert.rejects(publisher.week(owner,{...intent,idempotencyKey:randomUUID(),methodology:oversized} as never),status(400))
  assert.deepEqual(await history(readOnly,{category:'blocks',fromDate:'2026-11-23',toDate:'2026-11-29'}),blocks)
  assert.equal((await fresh(readOnly,{date:'2026-11-24'})).dateOnlyWorkouts.length,1)
})

test('Sunday transition reuses the previous block event and saves the approved remaining week',async()=>{
  const week={timeZone:'America/Chicago',title:'Synthetic transition',focus:'Consistency'}
  const sunday={date:'2027-01-03',kind:'run',purpose:'Easy run'}
  const legacy=request({...week,weekStartsOn:'2026-12-28',days:[sunday]})
  const prior=await publisher.week(owner,legacy as never)
  assert.deepEqual(await publisher.week(owner,legacy as never),prior)
  await db.query("UPDATE stunna.athletes SET time_zone='America/Chicago' WHERE auth0_sub=$1",[subject])
  const localSaturday=createTrainingContextReader(()=>database,()=>new Date('2027-01-03T05:59:59Z'))
  assert.deepEqual((await localSaturday(owner,{})).calendar.map(d=>d.date),['2026-12-27','2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02'])
  const before=await read(owner,{date:sunday.date})
  assert.deepEqual(before.dateOnlyWorkouts[0].block.methodology?.weeklyStructure,[{weekday:7,slots:['Easy run']}])
  assert.deepEqual(before.dateOnlyWorkouts.map(w=>w.id),prior.plannedSessionIds)
  const handoff={reviewedWeekStartsOn:'2026-12-27',observations:[],assessment:'Synthetic review',
    constraintsAndIntent:[],approvedDecisions:[],pendingIdeas:[],questionsOrEvidenceGaps:[],evidenceReferences:[]}
  const methodology={weeklyStructure:[{weekday:6,slots:['Easy run']}],progressionRules:[],sourceReferences:[],coachingHandoff:handoff}
  const intent=request({...week,weekStartsOn:sunday.date,days:[{...sunday,date:'2027-01-09'}],methodology})
  const saved=await publisher.week(owner,intent as never)
  const saturday=await read(owner,{date:'2027-01-09'})
  assert.deepEqual(saturday.calendar,(await read(owner,{date:sunday.date})).calendar)
  assert.equal(saturday.calendar[0].workoutCount,1)
  assert.deepEqual(saturday.dateOnlyWorkouts.map(w=>w.id),saved.plannedSessionIds)
  assert.deepEqual((await read(owner,{date:'2027-01-04'})).weeklyHandoffs[0].coachingHandoff,handoff)
  assert.equal((await read(owner,{date:'2027-01-10'})).calendar[0].date,'2027-01-10')
  assert.equal((await read(owner,{date:sunday.date},1)).calendar[0].date,'2026-12-28')
  assert.equal(weeklyIntentFields.safeParse({...intent,weekStartsOn:'invalid'}).success,false)
  for(const reviewedWeekStartsOn of ['2026-12-29','2026-12-28','invalid'])
    assert.equal(weeklyIntentFields.safeParse({...intent,methodology:{...methodology,coachingHandoff:{...handoff,reviewedWeekStartsOn}}}).success,false)
  assert.equal(weeklyIntentFields.safeParse({...intent,days:[{...sunday,date:'2027-01-10'}]}).success,false)
})

test('approved strategy revisions, linked week, early close and successor survive fresh reads',async()=>{
  const base={operation:'save_strategic_block',startsOn:'2027-01-03',endsOn:'2027-02-13',approvalNote:'Synthetic approval'}
  const plan={title:'Foundation',objectives:'Build endurance',baseline:'Synthetic baseline',methodology:'Alternate load',
    progression:'Assess weekly',constraints:[],evidenceReferences:['synthetic-observation'],pendingIdeas:['Possible extra ride']}
  const open=request({...base,action:'open',expectedRevision:0,plan})
  await assert.rejects(service.write(readOnly,open),status(403))
  const created=await service.write(owner,open)
  assert.deepEqual(await service.write(owner,open),created)
  const blockId=created.blockId
  const write=(change:object)=>service.write(owner,request({...base,blockId,...change}))
  await write({action:'assess',assessment:'Synthetic intermediate assessment',expectedRevision:1})
  await assert.rejects(write({action:'revise',expectedRevision:1,plan}),status(409))
  await write({action:'revise',endsOn:'2027-02-20',expectedRevision:2,plan})
  const week=await service.write(owner,request({operation:'save_weekly_intent',strategicBlockId:blockId,weekStartsOn:'2027-02-14',
    timeZone:'America/Chicago',title:'Approved week',focus:'Maintain',methodology:{weeklyStructure:[],progressionRules:[],sourceReferences:[],
      coachingHandoff:{reviewedWeekStartsOn:'2027-02-07',observations:[],assessment:'Synthetic weekly assessment',constraintsAndIntent:[],
        approvedDecisions:[],pendingIdeas:[],questionsOrEvidenceGaps:[],evidenceReferences:[]}},days:[{date:'2027-02-15',kind:'bike',purpose:'Easy'}]}))
  assert.equal(week.plannedSessionIds?.length,1)
  const active=await read(owner,{date:'2027-02-16'})
  assert.equal(active.strategicBlocks.active?.revision,3)
  assert.equal(active.strategicBlocks.active?.strategy.assessment,'Synthetic intermediate assessment')
  await write({action:'close',endsOn:'2027-02-16',expectedRevision:3,aar:'Synthetic final AAR'})
  const successor=await service.write(owner,request({...base,startsOn:'2027-02-17',endsOn:'2027-03-10',action:'open',expectedRevision:0,predecessorId:blockId,plan}))
  const next=await read(owner,{date:'2027-02-18'})
  assert.equal(next.strategicBlocks.weeklyHandoffs[0].weekId,week.blockId)
  assert.equal(next.strategicBlocks.active?.id,successor.blockId)
  assert.equal(next.strategicBlocks.priorCloseout?.strategy.aar,'Synthetic final AAR')
  assert.equal((await db.query('SELECT revision FROM stunna.block_context_revisions WHERE block_id=$1',[blockId])).rows.length,4)
})

test('both publisher entry points direct logistics to notes without creating a plan',async()=>{
 const cue={phase:'transition',modality:'other',label:'Acquire GPS outdoors',durationSeconds:null,targets:[],rpe:null}
 const input=request({operation:'publish_approved_workout',newPlan:{date:'2027-02-15',timeZone:'UTC',kind:'run',purpose:'Synthetic transition'},expectedPrescriptionRevision:0,title:'Test',overview,approvalNote:'Synthetic owner-approved example',exercises:[{...run[0],intervalBlocks:[{repeat:1,segments:[cue,...run[0].intervalBlocks[0].segments]}]}]})
 await assert.rejects(publisher.publish(owner,asMcp(input) as never),/exercise notes/)
 await assert.rejects(service.write(owner,input as never),/exercise notes/)
})

test('approved weekly overviews follow plan IDs through independent publication and rest days',async()=>{
  const {durationEstimate,effortSummary}=await import('../lib/training/workout-summary')
  const date='2027-04-05'
  const day={date,kind:'strength',purpose:'Maintain pressing strength',overview:{
    title:'Upper A',objective:'Practice the press.',intensity:'Moderate',rationale:'Build repeatable technique.',
    expectedDurationMinutes:{min:50,max:50}}}
  const input=request({weekStartsOn:'2027-04-04',timeZone:'UTC',focus:'Maintain consistency',
    title:'B4W2 — Practice',days:[day,{date,kind:'run',purpose:'Run easy',overview:{title:'Easy hills'}},
      {date,kind:'other',purpose:'B4W2 — Easy Row — 70 minutes. RPE 3–4. Keep strokes smooth. Details pending.'},
      {date,kind:'other',purpose:'Hard Row — 35 minutes. Drive through the legs.'}],
    methodology:{weeklyStructure:[{weekday:2,slots:['Rest']}],progressionRules:[],sourceReferences:[]}})
  const parsed=weeklyIntentFields.parse(input)
  for(const overview of [{title:' '},{objective:'a'.repeat(401)},{plannedSessionId:tuesday},{expectedDurationMinutes:{min:12,max:4}}])
    assert.equal(weeklyIntentFields.safeParse({...input,days:[{...day,overview}]}).success,false)
  await assert.rejects(publisher.week(readOnly,parsed),status(403))
  await assert.rejects(publisher.week(other,parsed),status(403))
  const receipt=await publisher.week(owner,parsed)
  assert.deepEqual(await publisher.week(owner,parsed),receipt)
  const [id,second,easyId,hardId]=receipt.plannedSessionIds!
  const prior=await read(owner,{date})
  assert.equal(prior.selectedWeek.label,'Block 4 · Week 2')
  const card=prior.dateOnlyWorkouts.find(w=>w.id===id)!
  assert.deepEqual(card.intent,day.overview)
  assert.equal(durationEstimate(card),'No duration history yet')
  assert.equal(effortSummary(card),'Moderate')
  const runCard=prior.dateOnlyWorkouts.find(w=>w.id===second)!
  assert.equal(durationEstimate(runCard),'No duration history yet')
  assert.equal(effortSummary(runCard),'Intensity not specified')
  assert.equal(await service.workout(owner,id),null)
  const rest=await read(owner,{date:'2027-04-06'})
  assert.equal(rest.selectedWeek.label,'Block 4 · Week 2')
  assert.deepEqual(rest.selectedWeek.methodology?.weeklyStructure[0].slots,['Rest'])
  assert.equal((await read(owner,{date:'2027-04-11'})).selectedWeek.label,null)

  // Synthetic rows exercise real runtime grants and the production history query.
  const athlete=(await db.query<{id:string}>('SELECT id FROM stunna.athletes WHERE auth0_sub=$1',[subject])).rows[0].id
  for(const [index,minutes] of [40,45,100,90,80,70,60,0].entries()){
    const plan=randomUUID(), actual=randomUUID(),title=index===2?'Upper B':'Upper A'
    const source=index===3?'synthetic':'manual'
    const kind=index===4?'run':'strength'
    const start='2025-01-0'+(index+1)+'T12:00:00Z'
    await db.query(`INSERT INTO stunna.planned_sessions(id,athlete_id,block_id,planned_on,time_zone,kind,purpose,source)
      VALUES($1,$2,$3,$4,'UTC',$5,'Synthetic fixture','manual')`,[plan,athlete,receipt.blockId,start.slice(0,10),kind])
    await db.query(`INSERT INTO stunna.prescription_revisions(athlete_id,planned_session_id,revision,title,exercises,change_reason,source)
      VALUES($1,$2,1,$3,$4,'Fixture',$5)`,[athlete,plan,title,JSON.stringify(strength),source])
    await db.query(`INSERT INTO stunna.actual_sessions(id,athlete_id,planned_session_id,started_at,completed_at,status,source,prescription_revision,prescription_snapshot)
      VALUES($1,$2,$3,$4,$4::timestamptz + $5 * interval '1 minute','completed','manual',1,$6)`,
      [actual,athlete,plan,start,minutes,JSON.stringify({title,kind})])
    if(index===5) await db.query(`INSERT INTO stunna.write_requests(athlete_id,idempotency_key,request_hash,result)
      VALUES($1,$2,$3,$4)`,[athlete,randomUUID(),'a'.repeat(64),JSON.stringify({actualSessionId:actual,completedAt:start,cardio:{phase:'partial'}})])
    if(index===6) await db.query(`INSERT INTO stunna.audit_events(id,athlete_id,actor_sub,operation,entity_type,entity_id,after_revision,reason,source)
      VALUES($1,$2,$3,'review:skipped','historical_status',$4,1,'Fixture','api')`,[randomUUID(),athlete,subject,actual])
  }
  // Legacy rows have no weekly overview. Only same-owner, same-family elapsed
  // clocks count even when the week and number of intervals have changed.
  const {overviewFields}=await import('../lib/training/workout-summary')
  const another=randomUUID()
  await db.query("INSERT INTO stunna.athletes(id,auth0_sub) VALUES($1,$2)",[another,'synthetic-other-'+another])
  for(const [i,minutes] of [22,27,80,100].entries()){
    const historicalOwner=i===3?another:athlete
    const historicalBlock=randomUUID(), plan=randomUUID()
    const title='B3W'+(i+1)+' — '+(i===2?'Hard Row + Upper A':'Easy Row')+' — '+(i+2)+' × 8 min'
    const start='2025-02-0'+(i+1)+'T12:00:00Z'
    await db.query(`INSERT INTO stunna.training_blocks(id,athlete_id,title,goal,starts_on,ends_on,source)
      VALUES($1,$2,$3,'Fixture','2025-02-01','2025-02-07','manual')`,[historicalBlock,historicalOwner,'Block 3 Week '+(i+1)])
    await db.query(`INSERT INTO stunna.planned_sessions(id,athlete_id,block_id,planned_on,time_zone,kind,purpose,source)
      VALUES($1,$2,$3,$4,'UTC','other','Fixture','manual')`,[plan,historicalOwner,historicalBlock,start.slice(0,10)])
    await db.query(`INSERT INTO stunna.prescription_revisions(athlete_id,planned_session_id,revision,title,exercises,change_reason,source)
      VALUES($1,$2,1,$3,$4,'Fixture','manual')`,[historicalOwner,plan,title,JSON.stringify(strength)])
    await db.query(`INSERT INTO stunna.actual_sessions(id,athlete_id,planned_session_id,started_at,completed_at,status,source,prescription_revision,prescription_snapshot)
      VALUES($1,$2,$3,$4,$4::timestamptz + $5 * interval '1 minute','completed','manual',1,$6)`,
      [randomUUID(),historicalOwner,plan,start,minutes,JSON.stringify({title,kind:'other'})])
  }
  const current=()=>read(owner,{date})
  const before=(await current()).dateOnlyWorkouts
  const easy=before.find(w=>w.id===easyId)!
  assert.equal(easy.intent,undefined)
  assert.equal(easy.prescription,null)
  assert.equal(overviewFields(easy)?.title,'B4W2 — Easy Row')
  assert.equal(overviewFields(easy)?.objective,'70 minutes. RPE 3–4. Keep strokes smooth.')
  assert.equal(effortSummary(easy),'RPE 3–4')
  assert.deepEqual(easy.estimate,{minutes:25,samples:2})
  assert.equal(durationEstimate(easy),'About 25 min')
  assert.equal(durationEstimate(before.find(w=>w.id===hardId)!),'No duration history yet')
  assert.equal(await service.workout(owner,easyId),null)
  assert.equal((await db.query<{purpose:string}>('SELECT purpose FROM stunna.planned_sessions WHERE id=$1',[easyId])).rows[0].purpose,parsed.days[2].purpose)
  const getCard=async()=> (await current()).dateOnlyWorkouts.find(w=>w.id===id)!
  assert.equal(durationEstimate(await getCard()),'About 45 min')
  assert.equal((await getCard()).estimate?.samples,2)
  publishNow=new Date("2027-04-05T12:00:00Z")
  const publish=(revision:number,minutes:{min:number;max:number}|null,title="Upper A")=>service.write(owner, request({
    operation:'publish_approved_workout',plannedSessionId:id,expectedPrescriptionRevision:revision,
    title:'Block 4 · Week 2 — '+title,overview:{...overview,expectedDurationMinutes:minutes},
    exercises:strength,approvalNote:'Owner approved this synthetic workout'}))
  await publish(0,null)
  assert.equal(durationEstimate(await getCard()),'About 45 min')
  assert.equal((await getCard()).estimate?.samples,2)
  await publish(1,null,'Upper B')
  const changed=await getCard()
  assert.equal(changed.intent?.title,'Upper A')
  assert.equal(changed.prescription?.title,'Block 4 · Week 2 — Upper B')
  assert.equal(durationEstimate(changed),'About 100 min')
  assert.deepEqual(changed.estimate,{minutes:100,samples:1})
  assert.deepEqual((await current()).dateOnlyWorkouts.find(w=>w.id===second),runCard)
  await publish(2,null,'Upper C')
  assert.equal((await getCard()).estimate,undefined)
  assert.equal(durationEstimate(await getCard()),'No duration history yet')
  await publish(3,{min:30,max:40},'Upper B')
  assert.equal(durationEstimate(await getCard()),'About 30–40 min')
  const after=await current()
  assert.deepEqual(after.dateOnlyWorkouts.find(w=>w.id===easyId),easy)
  assert.deepEqual(after.dateOnlyWorkouts.find(w=>w.id===second),runCard)
  assert.equal(after.dateOnlyWorkouts.filter(w=>w.id===id).length,1)
  assert.equal(await service.workout(owner,id),null)
})

test('weekly titles and scheduling estimates require a comparable workout identity',async()=>{
  const {cardTitle,weekLabel,estimateDuration}=await import('../lib/training/planning')
  const block='Block 4 · Week 2'
  assert.equal(weekLabel('Block 4 - Week 2: Precision'),block)
  assert.equal(cardTitle('Block 4 · Week 2 — Upper A',block),'Upper A')
  for(const title of ['Block 4 · Week 20 — Upper A','Block 4 · Week 2','Block 3 Week 2 Upper A','Press — Block 4 Week 2'])
    assert.equal(cardTitle(title,block),title)
  const target={title:'Upper A',kind:'strength',block}
  const rows=[30,35,40,45,50,100].map((minutes,i)=>({...target,title:'B4 W2: Upper A',id:String(i),seconds:minutes*60}))
  assert.deepEqual(estimateDuration(target,[rows[0],...rows]),{minutes:40,samples:5})
  assert.deepEqual(estimateDuration(target,rows.map(row=>({...row,started:'same'}))),{minutes:30,samples:1})
  assert.deepEqual(estimateDuration(target,[rows[1]]),{minutes:35,samples:1})
  for(const title of ['Upper','Upper B','Block 4 Week 3 Upper A','strength',''])
    assert.equal(estimateDuration({...target,title},rows),undefined)
  for(const seconds of [Infinity,NaN,-1,0,86401])
    assert.equal(estimateDuration(target,[{...rows[0],seconds}]),undefined)
})

test('block review preserves rest days and distinguishes extra recovery from a completed plan',async()=>{
  const {readBlockReview}=await import('../lib/training/block-review')
  const browser:TrainingPrincipal={...owner,source:'browser'}
  const {rows:[a]}=await db.query<{id:string}>('SELECT id FROM stunna.athletes WHERE auth0_sub=$1',[subject])
  const block=randomUUID(), planned=randomUUID()
  const strategy={startsOn:'2025-05-04',endsOn:'2025-05-10',status:'active',plan:{title:'Test'}}
  await db.query("INSERT INTO stunna.training_blocks(id,athlete_id,title,goal,starts_on,ends_on,source) VALUES($1,$2,'Test','Dates',$3,$4,'manual')",[block,a.id,strategy.startsOn,strategy.endsOn])
  await db.query("INSERT INTO stunna.block_context_revisions(athlete_id,block_id,revision,context,change_reason) VALUES($1,$2,1,$3,'Test')",[a.id,block,JSON.stringify({strategy,action:'open'})])
  await db.query(`INSERT INTO stunna.planned_sessions(id,athlete_id,block_id,planned_on,time_zone,kind,purpose,source) VALUES
    ($1,$2,$3,'2025-05-05','UTC','other','Rest day','manual'),
    ($4,$2,$3,'2025-05-06','UTC','mobility','Stretch','manual')`,[randomUUID(),a.id,block,planned])
  for(const date of ['2025-05-05','2025-05-06']){
    await service.write(browser,request({operation:'log_recovery',date,timeZone:'UTC',startedAt:date+'T16:00:00Z',
      minutes:15,activity:'Stretching',sessionRpe:2,plan:date==='2025-05-05'?null:{id:planned,revision:0}}))
    const week=(await readBlockReview(owner,block,()=>database,()=>new Date('2025-05-08T14:00Z')))!.detail!.weeks[0]
    assert.deepEqual(week.rest,['2025-05-05'])
    assert.deepEqual(week.counts.get('mobility'),{planned:1,completed:date==='2025-05-05'?0:1,future:0,extra:1})
  }
})

test('owner manual recovery is atomic, local-date based and independently readable',async()=>{
  const date='2025-07-05'
  const browser:TrainingPrincipal={...owner,source:'browser'}
  const cmd=request({operation:'log_recovery',date,timeZone:'America/Chicago',
    startedAt:'2025-07-06T04:55:00Z',minutes:20,sessionRpe:1.5,activity:'Yoga',
    classTitle:'Synthetic class',notes:'Synthetic notes',plan:null})
  await assert.rejects(service.write(owner,cmd),status(403))
  await assert.rejects(service.write({...browser,scopes:['training.read']},cmd),status(403))
  await assert.rejects(service.write({...browser,subject:other.subject},cmd),status(403))
  for(const invalid of [{minutes:0},{sessionRpe:null},{sessionRpe:4.9},{date:'2025-07-06'},
    {activity:'strength'},{date:'2099-01-01',startedAt:'2099-01-01T17:00:00Z'}]){
    await assert.rejects(service.write(browser,{...cmd,...invalid}),status(400))
  }
  const [a,b]=await Promise.all([service.write(browser,cmd),service.write(browser,cmd)])
  assert.deepEqual(a,b)
  assert.equal(a.completedAt,'2025-07-06T05:15:00.000Z')
  await assert.rejects(service.write(browser,{...cmd,minutes:22}),status(409))
  await assert.rejects(service.write(browser,{...cmd,idempotencyKey:randomUUID()}),status(409))
  const day=await read(owner,{date})
  assert.equal(day.dateOnlyWorkouts.length,1)
  const card=day.dateOnlyWorkouts[0]
  assert.equal(card.id,a.plannedSessionId)
  assert.equal(card.prescription,null)
  assert.deepEqual(card.recovery,{title:'Yoga — Synthetic class',minutes:20,linked:false})
  const actual=await service.workout(owner,card.id)
  assert.equal(actual?.id,a.actualSessionId)
  assert.equal(actual?.status,'completed')
  const result=await service.results(owner,actual!.id)
  assert.equal(result.notes,'Synthetic notes')
  assert.equal(result.sessionRpe,1.5)
  assert.deepEqual(result.recovery,card.recovery)
  const page=await createTrainingHistoryReader(()=>database)(owner,{category:'workouts',fromDate:date,toDate:date})
  assert.equal(page.records.length,1)
  assert.equal(page.records[0].id,actual!.id)
  assert.deepEqual(page.records[0].details.recovery,card.recovery)
})

test('recovery explicitly links only eligible plans and preserves drafts and siblings',async()=>{
  const browser:TrainingPrincipal={...owner,source:'browser'}
  const date='2025-08-04'
  const svc=createTrainingService(database,()=>new Date(date+'T23:00:00Z'))
  const week=await svc.write(browser,request({operation:'save_weekly_intent',weekStartsOn:'2025-08-03',
    timeZone:'UTC',title:'Synthetic recovery',focus:'Independent sessions',
    days:['strength','mobility','mobility','mobility'].map((kind,i)=>({date,kind,purpose:'Synthetic '+i}))}))
  const [lift,flow,draft,planned]=week.plannedSessionIds!
  const save=(id:string,revision=0,hour=13)=>svc.write(browser,request({operation:'log_recovery',date,timeZone:'UTC',
    startedAt:date+'T'+hour+':00:00Z',minutes:15,activity:'Stretching',sessionRpe:2,plan:{id,revision}}))
  await assert.rejects(save(lift),status(409))
  await assert.rejects(save(randomUUID()),status(409))
  assert.equal((await read(owner,{date})).dateOnlyWorkouts.filter(w=>w.canLogRecovery).length,3)
  for (const plannedSessionId of [draft,planned]) await svc.write(browser,request({
    operation:'publish_approved_workout',plannedSessionId,expectedPrescriptionRevision:0,title:'Floor work',overview:null,
    exercises:[{key:'stretch',name:'Stretch',sets:null,reps:null,durationSeconds:900,target:null,restSeconds:null,notes:null}],
    approvalNote:'Synthetic approval for a separate movement'}))
  const started=await svc.write(browser,request({operation:'start_workout',plannedSessionId:draft,expectedPrescriptionRevision:1,expectedSessionRevision:0}))
  await assert.rejects(save(draft,1),status(409))
  await assert.rejects(save(planned,0),status(409))
  const a=await save(flow)
  assert.equal(a.plannedSessionId,flow)
  await assert.rejects(save(flow,0,14),status(409))
  const b=await save(planned,1,15)
  assert.equal((await svc.workout(owner,planned))?.prescriptionRevision,1)
  assert.equal((await svc.results(owner,b.actualSessionId!)).sessionRpe,2)
  assert.equal(await svc.workout(owner,lift),null)
  assert.deepEqual(await svc.workout(owner,draft),started.workout)
  const cards=(await read(owner,{date})).dateOnlyWorkouts
  assert.equal(cards.length,4)
  assert.equal(cards.filter(w=>w.recovery?.linked).length,2)
  assert.equal(cards.filter(w=>w.canLogRecovery).length,0)
})

test('MCP superset positions are explicit, disjoint and scoped to the pinned workout', async t => {
  const service = createTrainingService(database, () => new Date('2027-04-16T12:00:00Z'))
  const adapter = createMcpTrainingPublisher(() => service)
  const mcp = createEricHealthMcpServer(false, {canReadOura:false, trainingPrincipal:owner,
    publishingAdapter:adapter, actualsAdapter:createMcpTrainingActuals(()=>service)})
  const client = new Client({name:'synthetic-superset', version:'1'})
  const [local, remote] = InMemoryTransport.createLinkedPair()
  await mcp.connect(remote)
  await client.connect(local)
  t.after(async () => { await client.close(); await mcp.close() })
  const tool = (await client.listTools()).tools.find(t=>t.name==='publish_approved_workout')!
  assert.match(JSON.stringify(tool.inputSchema), /supersetPositions/)
  const proposal = {
    expectedPrescriptionRevision:0, title:'Synthetic supersets', overview,
    newPlan:{date:'2027-04-16', timeZone:'UTC', kind:'strength', purpose:'Synthetic paired work'},
    approvalNote:'Synthetic owner approved the alternating rounds',
  }
  const pair = {...strength[0], supersetPositions:[1,2]}
  const third = {...strength[0], key:'press', name:'Press'}
  const invalid = [
    ...[[], [1], [1,1], [2,1], [1,3], [1,2,3,4], [0,1], [1,1.5], [1,randomUUID()]]
      .map(supersetPositions => [{...pair,supersetPositions}, strength[1], third]),
    [pair, {...strength[1],supersetPositions:[2,3]}, third],
    [pair, {...strength[1],sessionId:randomUUID()}],
    [pair, run[0]], [pair, strength[0]],
  ]
  for (const exercises of invalid)
    await assert.rejects(adapter.publish(owner,request({...proposal, exercises}) as never),status(400))

  assert.match(tool.description!, /verify supersetPositions/)
  const first = {...strength[0],name:'A1. Squat'}
  const second = {...strength[1],name:'A2. Row'}
  for (const exercises of [[first,second], [first,{...second,supersetPositions:[2,3]},third],
    [{...first,name:'B1) Squat'},{...second,name:'b2) Row'}]]) {
    const rejected = await client.callTool({name:tool.name, arguments:request({...proposal,exercises})})
    assert.ok(rejected.isError)
    assert.match(JSON.stringify(rejected.content), /supersetPositions.*first member/)
  }
  assert.equal((await read(owner,{date:proposal.newPlan.date})).dateOnlyWorkouts.length,0)
  const exercises = [{...first,supersetPositions:[1,2]}, second, {...strength[0],supersetPositions:[3,4]}, third]
  const input = request({...proposal, exercises})
  const publish = () => client.callTool({name:tool.name, arguments:input})
  const published = await publish()
  assert.ok(!published.isError)
  assert.deepEqual((await publish()).structuredContent, published.structuredContent)
  const id = (published.structuredContent as {plannedSessionId:string}).plannedSessionId
  const day = await read(owner,{date:proposal.newPlan.date})
  const approved = day.dateOnlyWorkouts.find(w=>w.id===id)!.prescription!
  assert.deepEqual(approved.exercises.map(e=>e.supersetPositions), [[1,2],undefined,[3,4],undefined])
  const {workout} = await service.write(owner, request({operation:'start_workout', plannedSessionId:id,
    expectedPrescriptionRevision:1, expectedSessionRevision:0}))
  const pinned = workout!.snapshot!
  assert.deepEqual(pinned.exercises, exercises)
  const ids = pinned.occurrences.map(o=>o.id)
  assert.equal(new Set(ids).size,4)
  await adapter.publish(owner, request({...proposal, plannedSessionId:id, newPlan:undefined,
    expectedPrescriptionRevision:1, exercises:[first,{...second,name:'B2. Row'}]}) as never)
  assert.deepEqual((await service.workout(owner,id))?.snapshot, pinned)
  let revision = workout!.revision
  for (const [index, reps] of [[0,4],[1,8],[2,6]]) {
    const saved = await service.write(owner, request({operation:'log_workout',sessionId:workout!.id,
      expectedSessionRevision:revision, expectedItemRevision:0, item:{kind:'strength_set',
        occurrenceId:ids[index],setOrdinal:1,actual:{reps,load:null,rpe:null,source:'user_reported'}}}))
    revision = saved.sessionRevision!
    assert.deepEqual((await service.workout(owner,id))?.snapshot, pinned)
    assert.equal((await service.results(owner,workout!.id)).entries.length,index+1)
  }
  await service.write(owner, request({operation:'complete_workout',sessionId:workout!.id,
    sessionRpe:7,expectedSessionRevision:revision}))
  const saved = await client.callTool({name:'get_saved_workout_results',arguments:{plannedSessionId:id,history:true}})
  const history = saved.structuredContent as unknown as Awaited<ReturnType<typeof service.results>>
  assert.equal(history.status,'completed')
  const reader = createTrainingHistoryReader(()=>database)
  for (const [exerciseKey, expected] of [['squat',[ids[0],ids[2]]],['row',[ids[1]]]] as const) {
    const page = await reader(readOnly,{category:'workouts',exerciseKey})
    const entries = page.records.filter(record=>record.details.sessionId===workout!.id)
    assert.deepEqual(entries.map(record=>record.details.occurrenceId).sort(),[...expected].sort())
    assert.ok(entries.every(record=>record.details.setOrdinal===1 && record.details.sessionStatus==='completed'))
  }
  assert.deepEqual(history.exercisePrescriptions?.map(e=>e.supersetPositions),[[1,2],undefined,[3,4],undefined])
  assert.deepEqual(history.entries.map(e=>[e.occurrence_id,e.set_ordinal,'reps' in e.value && e.value.reps]),
    [[ids[0],1,4],[ids[1],1,8],[ids[2],1,6]])
  assert.deepEqual((await service.workout(owner,id))?.snapshot,pinned)
})

test('legacy paired names resume without inferring membership',async()=>{
  const date='2027-05-03'
  const svc=createTrainingService(database,()=>new Date(date+'T12:00:00Z'))
  const week=await svc.write(owner,request({operation:'save_weekly_intent',weekStartsOn:'2027-05-02',
    timeZone:'UTC',title:'Synthetic legacy week',focus:'Practice',days:[{date,kind:'strength',purpose:'Legacy'}]}))
  const plannedSessionId=week.plannedSessionIds![0]
  const rows=strength.map((e,i)=>({...e,name:'A'+(i+1)+'. '+e.name}))
  await db.query(`INSERT INTO stunna.prescription_revisions(athlete_id,planned_session_id,revision,title,exercises,change_reason,source)
    SELECT athlete_id,id,1,'Legacy',$2,'Fixture','manual' FROM stunna.planned_sessions WHERE id=$1`,
    [plannedSessionId,JSON.stringify(rows)])
  const {workout}=await svc.write(owner,request({operation:'start_workout',plannedSessionId,
    expectedPrescriptionRevision:1,expectedSessionRevision:0}))
  assert.deepEqual(workout!.snapshot!.exercises,rows)
  assert.deepEqual(await svc.workout(owner,plannedSessionId),workout)
})

test('explicit cancellation serializes with start and preserves neighboring workouts',async()=>{
  const date='2027-11-01'
  const svc=createTrainingService(database,()=>new Date(date+'T17:00:00Z'))
  const week=await svc.write(owner,request({operation:'save_weekly_intent',weekStartsOn:'2027-10-31',
    timeZone:'UTC',title:'Synthetic week',focus:'Independent sessions',
    days:['strength','mobility','bike'].map(kind=>({date,kind,purpose:'Synthetic '+kind}))}))
  const [lift,flow,ride]=week.plannedSessionIds!
  const publish=(plannedSessionId:string,exercises:unknown)=>svc.write(owner,request({operation:'publish_approved_workout',plannedSessionId,
    expectedPrescriptionRevision:0,title:'Synthetic workout',overview:null,exercises,approvalNote:'Synthetic approved independent session'}))
  await publish(flow,[{key:'flow',name:'Floor flow',sets:null,reps:null,durationSeconds:900,target:null,restSeconds:null,notes:null}])
  await publish(ride,[{key:'bike',name:'Ride',sets:null,reps:null,durationSeconds:900,target:null,restSeconds:null,notes:null}])
  const cancel={plannedSessionId:lift,expectedPrescriptionRevision:0,confirmed:true as const,idempotencyKey:randomUUID(),reason:'Approved change'}
  const api=createMcpTrainingPublisher(()=>svc)
  await assert.rejects(api.cancel(other,cancel))
  await assert.rejects(api.cancel(readOnly,cancel))
  await assert.rejects(api.cancel(owner,{...cancel,expectedPrescriptionRevision:1}))
  const receipt=await api.cancel(owner,cancel)
  assert.deepEqual(await api.cancel(owner,cancel),receipt)
  await assert.rejects(publish(lift,strength))
  const ctx=await read(owner,{date})
  assert.equal(ctx.calendar.find(d=>d.date===date)?.workoutCount,2)
  assert.deepEqual(ctx.dateOnlyWorkouts.filter(w=>w.cancelled).map(w=>w.id),[lift])
  assert.ok(await svc.preview(owner,flow))
  const start=(plannedSessionId:string)=>svc.write(owner,request({operation:'start_workout',plannedSessionId,expectedPrescriptionRevision:1,expectedSessionRevision:0}))
  const drop=(plannedSessionId:string)=>api.cancel(owner,{...cancel,plannedSessionId,expectedPrescriptionRevision:1,idempotencyKey:randomUUID()})
  const race=await Promise.allSettled([drop(ride),start(ride)])
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  if(race[0].status==='fulfilled'){
    await assert.rejects(svc.preview(owner,ride))
    await assert.rejects(start(ride))
  }
  await start(flow)
  await assert.rejects(drop(flow))

  // Scheduled slots sort before a date-only stretch in the old query.
  for(let i=0;i<8;i++){
    const {plannedSessionId}=await svc.write(owner,request({operation:'create_planned_session',plan:{
      blockId:week.blockId,scheduledAt:date+'T12:00:00Z',timeZone:'UTC',kind:'strength',purpose:'Overflow '+i,source:'manual'}}))
    await api.cancel(owner,{...cancel,plannedSessionId:plannedSessionId!,idempotencyKey:randomUUID()})
  }
  const crowded=await read(owner,{date})
  assert.equal(crowded.hasMoreWorkouts,true)
  assert.equal(crowded.calendar.find(d=>d.date===date)?.workoutCount,race[0].status==='fulfilled'?1:2)
  assert.equal(crowded.dateOnlyWorkouts.filter(w=>w.id===flow && w.prescription).length,1)
  assert.equal(crowded.workouts.length+crowded.dateOnlyWorkouts.length,8)
  assert.ok(crowded.workouts.some(w=>w.cancelled))
})

test('dedicated mobility publishes and completes independently of same-day main sessions',async()=>{
  const date='2027-08-02'
  const svc=createTrainingService(database,()=>new Date(date+'T17:00:00Z'))
  const week=await svc.write(owner,request({operation:'save_weekly_intent',weekStartsOn:'2027-08-01',
    timeZone:'UTC',title:'Synthetic recovery week',focus:'Independent sessions',
    days:['strength','mobility','run'].map(kind=>({date,kind,purpose:'Synthetic '+kind}))}))
  const ids=week.plannedSessionIds!
  assert.equal(new Set(ids).size,3)
  const recovery=[{key:'floor-flow',name:'Floor flow',sets:null,reps:null,durationSeconds:900,target:null,restSeconds:null,notes:null}]
  const sessions=[]
  const paired=[{...strength[0],supersetPositions:[1,2]},strength[1]]
  for(const [i,exercises] of [paired,recovery,run].entries()){
    const plannedSessionId=ids[i]
    assert.equal(await svc.workout(owner,plannedSessionId),null)
    const publish=request({operation:'publish_approved_workout',plannedSessionId,expectedPrescriptionRevision:0,
      title:'Synthetic workout '+i,overview:null,exercises,approvalNote:'Synthetic approved independent session'})
    const receipt=await svc.write(owner,publish)
    assert.deepEqual(await svc.write(owner,publish),receipt)
    sessions.push((await svc.write(owner,request({operation:'start_workout',plannedSessionId,
      expectedPrescriptionRevision:1,expectedSessionRevision:0}))).workout!)
  }
  const {daySections}=await import('../lib/training/day-overview')
  const cards=daySections((await read(owner,{date})).dateOnlyWorkouts)
  assert.deepEqual([cards.Strength,cards.Mobility,cards.Cardio].map(group=>group.map(c=>c.workout.id)),ids.map(id=>[id]))
  assert.deepEqual(sessions.map(s=>s.snapshot!.exercises),[paired,recovery,run])
  const {completionSummary}=await import('../lib/training/player-client')
  assert.equal(completionSummary(sessions[0],await svc.results(owner,sessions[0].id)).prescribed,5)
  const entry=await svc.write(owner,request({operation:'log_workout',sessionId:sessions[1].id,
    expectedSessionRevision:1,expectedItemRevision:0,item:{kind:'workout_note',notes:'Synthetic recovery'}}))
  await svc.write(owner,request({operation:'complete_workout',sessionId:sessions[1].id,sessionRpe:2,expectedSessionRevision:entry.sessionRevision}))
  for(const i of [0,2]) assert.deepEqual(await svc.workout(owner,ids[i]),sessions[i])
  assert.equal((await svc.results(owner,sessions[1].id)).notes,'Synthetic recovery')
  assert.equal((await svc.workout(owner,ids[1]))?.status,'completed')
  assert.equal((await read(owner,{date})).dateOnlyWorkouts.length,3)
})

test('confirmed recovery FIT uses the actual identity, deduplicates and leaves the session unchanged',async()=>{
  const {Encoder,Profile}=await import('@garmin/fitsdk')
  const {recoveryFit}=await import('../lib/training/recovery-fit')
  const {decodeGarminFitArchive}=await import('../lib/fit-activity')
  const date='2024-03-06', startedAt=date+'T12:00:00Z'
  const browser:TrainingPrincipal={...owner,source:'browser'}
  const receipt=await service.write(browser,request({operation:'log_recovery',plan:null,date,timeZone:'UTC',
    startedAt,minutes:20,activity:'Yoga',sessionRpe:2}))
  function recording(manufacturer='garmin',sport='training',offset=0,delay=0,bounds=false){
    const encoder=new Encoder()
    encoder.onMesg(Profile.MesgNum.FILE_ID,{type:'activity',manufacturer} as never)
    if(bounds)for(const time of [0,1200000])encoder.onMesg(Profile.MesgNum.RECORD,{
      timestamp:new Date(Date.parse(startedAt)+time),heartRate:100} as never)
    encoder.onMesg(Profile.MesgNum.SESSION,{sport,subSport:'yoga',startTime:new Date(Date.parse(startedAt)+offset),
      timestamp:new Date(Date.parse(startedAt)+1200000+offset+delay),totalElapsedTime:1200,totalTimerTime:1200} as never)
    return Buffer.from(encoder.close())
  }
  const call=(cmd:unknown,p=browser)=>recoveryFit(p,cmd,()=>database,async()=>({activities:[
    {activityId:11,activityType:{typeKey:'yoga'},startTimeGMT:startedAt,duration:1200,manufacturer:'garmin'},
    {activityId:12,activityType:{typeKey:'yoga'},startTimeGMT:startedAt,duration:1200,manufacturer:'peloton'}
  ]}),async id=>({activityId:id,...decodeGarminFitArchive(recording(id===12?'peloton':'garmin'),30,120,0,0,20,true)}))
  const preview={action:'preview',source:{file:recording().toString('base64')}}
  await assert.rejects(call(preview,owner),status(403))
  await assert.rejects(call(preview,{...browser,subject:other.subject}),status(403))
  await assert.rejects(call({...preview,source:{file:'invalid'}}),status(400))
  for(const bytes of [Buffer.alloc(50),recording('garmin','running'),recording().subarray(0,40)])
    await assert.rejects(call({...preview,source:{file:bytes.toString('base64')}}),status(422))
  const delayed=(bounds:boolean)=>call({...preview,source:{file:recording('garmin','training',0,180000,bounds).toString('base64')}})
  await assert.rejects(delayed(false),status(422))
  const verified=await delayed(true)
  assert.equal(verified.seconds,1200)
  assert.equal(verified.hasHeartRate,true)
  assert.equal(verified.start,startedAt.replace('Z','.000Z'))
  const {hash}=await call(preview)
  const attach={...preview,action:'attach',confirmedHash:hash,session:receipt.actualSessionId,revision:receipt.sessionRevision,idempotencyKey:randomUUID()}
  await assert.rejects(call({...attach,session:randomUUID()}),status(404))
  await assert.rejects(call({...attach,revision:9}),status(409))
  const far={file:recording('garmin','training',3600000).toString('base64')}
  await assert.rejects(call({...attach,source:far,confirmedHash:(await call({...preview,source:far})).hash}),status(409))
  const [a,b]=await Promise.all([call(attach),call(attach)])
  assert.deepEqual(a,b)
  await assert.rejects(call({...attach,idempotencyKey:randomUUID()}),status(409))
  const previous=process.env.GARMIN_MCP_ENABLED
  try{
    process.env.GARMIN_MCP_ENABLED='true'
    const choices=await call({action:'list',date})
    assert.equal(choices.choices[1].id,12)
    const pages=await recoveryFit(browser,{action:'list',date},()=>database,async(_limit,range)=>({
      activities:Array.from({length:20},(_,i)=>({activityId:(range?.offset??0)+i+1,activityType:{typeKey:'yoga_flow'},startTimeGMT:startedAt})),
      nextOffset:(range?.offset??0)+20}))
    assert.equal(pages.choices.length,60)
    assert.equal(pages.truncated,true)
    await assert.rejects(call({...attach,source:{activityId:11,date},idempotencyKey:randomUUID()}),status(409))
    const source={activityId:12,date}
    const peloton=await call({...preview,source})
    await call({...attach,source,confirmedHash:peloton.hash,idempotencyKey:randomUUID()})
    const next='2024-03-07'
    const dated=createTrainingService(database,()=>new Date(next+'T18:00:00Z'))
    const week=await dated.write(browser,request({operation:'save_weekly_intent',weekStartsOn:'2024-03-03',
      timeZone:'UTC',title:'Synthetic FIT',focus:'Independent sessions',days:[{date:next,kind:'mobility',purpose:'Yoga'}]}))
    const id=week.plannedSessionIds![0]
    await dated.write(browser,request({operation:'publish_approved_workout',plannedSessionId:id,
      expectedPrescriptionRevision:0,title:'Flow',overview:null,approvalNote:'Approved synthetic recovery',
      exercises:[{key:'yoga',name:'Yoga',sets:null,reps:null,durationSeconds:1200,target:null,restSeconds:null,notes:null}]}))
    const linked=await dated.write(browser,request({operation:'log_recovery',plan:{id,revision:1},date:next,timeZone:'UTC',
      startedAt:next+'T12:00:00Z',minutes:20,activity:'Yoga',sessionRpe:2}))
    const synced={activityId:12,date:next}
    const attachLinked=(action:string,confirmedHash?:string)=>recoveryFit(browser,{action,source:synced,
      ...(confirmedHash && {confirmedHash,idempotencyKey:randomUUID(),session:linked.actualSessionId,revision:linked.sessionRevision})},
      ()=>database,async()=>({activities:[{activityId:12,activityType:{typeKey:'yoga'},startTimeGMT:next+'T12:00:00Z',duration:1200}]}),
      async activityId=>({activityId,...decodeGarminFitArchive(recording('peloton','training',86400000),30,120,0,0,20,true)}))
    await assert.rejects(attachLinked('attach',(await attachLinked('preview')).hash),status(409))
    const local={file:recording('peloton','training',86400000).toString('base64')}
    await call({...attach,source:local,session:linked.actualSessionId,revision:linked.sessionRevision,
      confirmedHash:(await call({...preview,source:local})).hash,idempotencyKey:randomUUID()})
    const after=await service.results(browser,linked.actualSessionId!)
    assert.equal(after.recovery?.linked,true)
    assert.equal(after.sourceResult?.evidence[0].evidence.provider,'fit_upload_peloton')
    await assert.rejects(service.sources.candidates(browser,linked.actualSessionId!),status(409))
    process.env.GARMIN_MCP_ENABLED='false'
    await assert.rejects(call({action:'list',date}),status(404))
    assert.equal((await call(preview)).hash,hash)
  }finally{if(previous===undefined)delete process.env.GARMIN_MCP_ENABLED;else process.env.GARMIN_MCP_ENABLED=previous}
  const results=await service.results(owner,receipt.actualSessionId!)
  assert.equal(results.sessionRpe,2)
  assert.equal(results.sessionRevision,receipt.sessionRevision)
  assert.equal(results.sourceResult?.evidence.length,2)
  assert.equal(results.recovery?.minutes,20)
  assert.equal((await read(owner,{date})).dateOnlyWorkouts.length,1)
})

test('legacy timed block separates on fresh reads without changing the stored prescription',async()=>{
  const {daySections}=await import('../lib/training/day-overview')
  const date='2027-10-04'
  const svc=createTrainingService(database,()=>new Date(date+'T12:00:00Z'))
  const title='Practice + 6 min mobility'
  const week=await svc.write(owner,request({operation:'save_weekly_intent',weekStartsOn:'2027-10-03',
    timeZone:'UTC',title:'Synthetic mixed week',focus:'Practice',days:[{date,kind:'strength',purpose:title,
      overview:{title,objective:'Practice + 6 min hip mobility (30–50 min total)'}}]}))
  const plannedSessionId=week.plannedSessionIds![0]
  const tail=['hip-flexor-stretch','cat-cow'].map(key=>({key,name:key,sets:3,reps:null,durationSeconds:60,
    target:null,restSeconds:null,notes:'Stay relaxed.'}))
  // Seed historical data directly. The current publisher must reject this shape.
  await db.query(`INSERT INTO stunna.prescription_revisions(athlete_id,planned_session_id,revision,title,overview,exercises,change_reason,source)
    SELECT athlete_id,id,1,$2,$3,$4,'Fixture','manual' FROM stunna.planned_sessions WHERE id=$1`,
    [plannedSessionId,title,JSON.stringify({...overview,rationale:'Practice plus 6 min mobility. Take breaks.'}),
      JSON.stringify([...strength,...tail])])
  const saved=(await read(owner,{date})).dateOnlyWorkouts
  const {Strength,Mobility}=daySections(saved)
  assert.equal(Strength[0].workout.intent?.objective,'Practice')
  assert.equal(Strength[0].workout.prescription?.overview?.rationale,'Practice. Take breaks.')
  assert.deepEqual(Strength[0].workout.prescription?.overview?.expectedDurationMinutes,{min:24,max:44})
  assert.equal(Mobility[0].parent,plannedSessionId)
  assert.deepEqual(Mobility[0].workout.prescription?.exercises.map(e=>e.key),tail.map(e=>e.key))
  assert.deepEqual((await read(owner,{date})).dateOnlyWorkouts,saved)
  const {workout}=await svc.write(owner,request({operation:'start_workout',plannedSessionId,
    expectedPrescriptionRevision:1,expectedSessionRevision:0}))
  assert.deepEqual(workout!.snapshot!.exercises,[...strength,...tail])
  assert.deepEqual(await svc.workout(owner,plannedSessionId),workout)
})

test('dedicated mobility rejection is actionable and atomic for new and existing strength plans',async t=>{
  const date='2027-10-12'
  const svc=createTrainingService(database,()=>new Date(date+'T12:00:00Z'))
  const mcp=createEricHealthMcpServer(false,{canReadOura:false,trainingPrincipal:owner,
    publishingAdapter:createMcpTrainingPublisher(()=>svc),actualsAdapter:createMcpTrainingActuals(()=>svc)})
  const client=new Client({name:'synthetic-mobility',version:'1'})
  const [local,remote]=InMemoryTransport.createLinkedPair()
  await mcp.connect(remote)
  await client.connect(local)
  t.after(async()=>{await client.close();await mcp.close()})
  const tail={key:'wall-slides',name:'Wall slides',sets:2,reps:null,durationSeconds:60,target:null,restSeconds:0,notes:null}
  const input=request({newPlan:{date,timeZone:'UTC',kind:'strength',purpose:'Synthetic practice'},
    expectedPrescriptionRevision:0,title:'Practice + 2 min mobility',overview,
    exercises:[...strength,tail],approvalNote:'Synthetic publication fixture'})
  const call=(args:Record<string,unknown>)=>client.callTool({name:'publish_approved_workout',arguments:args})
  const rejected=await call(input)
  assert.ok(rejected.isError)
  assert.match(JSON.stringify(rejected.content),/separate mobility plan ID.*approval/)
  assert.equal((await read(owner,{date})).dateOnlyWorkouts.length,0)
  const valid={...input,title:'Practice',exercises:strength}
  const saved=await call(valid)
  assert.ok(!saved.isError)
  assert.deepEqual((await call(valid)).structuredContent,saved.structuredContent)
  const plannedSessionId=(saved.structuredContent as {plannedSessionId:string}).plannedSessionId
  const revision={...input,newPlan:undefined,plannedSessionId,expectedPrescriptionRevision:1,idempotencyKey:randomUUID()}
  assert.ok((await call(revision)).isError)
  assert.ok((await call({...revision,title:'Practice',exercises:[...strength,{...tail,key:'yoga'}]})).isError)
  const day=(await read(owner,{date})).dateOnlyWorkouts
  assert.equal(day.length,1)
  assert.equal(day[0].prescription?.revision,1)
  assert.equal(day[0].prescription?.exercises.length,strength.length)
  assert.ok(!(await call({...revision,exercises:[...strength,{...tail,key:'plank'}]})).isError)
})

test('mobility keeps paired and shared bouts, records partial work and completes without effort',async()=>{
  const {mobilityBouts,mobilityRows}=await import('../lib/training/mobility-bouts')
  const date='2027-09-07'
  const svc=createTrainingService(database,()=>new Date(date+'T17:00:00Z'))
  const week=await svc.write(owner,request({operation:'save_weekly_intent',weekStartsOn:'2027-09-05',
    timeZone:'UTC',title:'Synthetic week',focus:'Independent sessions',days:[{date,kind:'mobility',purpose:'Stretch'}]}))
  const plannedSessionId=week.plannedSessionIds![0]
  const movement={key:'floor',name:'Floor stretch',sets:1,reps:null,durationSeconds:120,target:null,restSeconds:null,notes:'60s per side. Move gently.'}
  for(const notes of ['Hold comfortably','1 minute per side or 2 minutes','45s per side.',null]){
    assert.equal(mobilityBouts({...movement,notes}).length,1)
  }
  const warmups=[{phase:'warmup',modality:'mobility',label:'Prepare',durationSeconds:30,targets:[],rpe:null}]
  const exercises=[movement,{...movement,key:"prepare",warmups,notes:null,durationSeconds:60},{...movement,key:'turn',notes:null,sideSeconds:60,sets:2},{...movement,key:'shared',notes:null,sets:2}]
  const publish=(exercises:unknown)=>svc.write(owner,request({operation:'publish_approved_workout',plannedSessionId,
    expectedPrescriptionRevision:0,title:'Synthetic stretch',overview:null,exercises,approvalNote:'Synthetic approval'}))
  await assert.rejects(publish([{...movement,sideSeconds:55}]))
  await publish(exercises)
  assert.equal((await read(owner,{date})).dateOnlyWorkouts[0].prescription?.exercises[2].sideSeconds,60)
  const preview=await svc.preview(owner,plannedSessionId)
  assert.equal(await svc.workout(owner,plannedSessionId),null)
  const rows=mobilityRows(preview!.snapshot,[])
  assert.deepEqual(rows.map(r=>r.seconds),[60,60,30,60,60,60,60,60,120,120])
  const start=()=>svc.write(owner,request({operation:'start_workout',plannedSessionId,expectedPrescriptionRevision:1,expectedSessionRevision:0}))
  const workout=(await start()).workout!
  const sessionId=workout.id
  const occurrenceId=workout.snapshot!.occurrences[0].id
  const check=(index:number,revision:number,checked=true)=>request({operation:'log_workout',sessionId,expectedSessionRevision:revision+1,
    expectedItemRevision:revision,item:{kind:'mobility_check',occurrenceId,index,checked}})
  await assert.rejects(svc.write(owner,check(2,0)))
  const left=check(0,0)
  const receipt=await svc.write(owner,left)
  assert.deepEqual(await svc.write(owner,left),receipt)
  await assert.rejects(svc.write(owner,check(1,0)))
  const saved=async()=>mobilityRows(workout.snapshot!,(await svc.results(owner,sessionId)).entries).map(r=>r.checked).slice(0,2)
  assert.deepEqual(await saved(),[true,false])
  assert.equal((await start()).workout!.id,sessionId)
  await svc.write(owner,check(1,1))
  assert.deepEqual(await saved(),[true,true])
  await svc.write(owner,check(0,2,false))
  const warmup=mobilityRows(workout.snapshot!,[])[2]
  assert.equal(warmup.interval,false)
  const warmupCheck={kind:'mobility_check',occurrenceId:warmup.id,index:0,checked:true}
  await svc.write(owner,request({operation:'log_workout',sessionId,expectedSessionRevision:4,expectedItemRevision:0,item:warmupCheck}))
  assert.equal(mobilityRows(workout.snapshot!,(await svc.results(owner,sessionId)).entries)[2].checked,true)
  const complete=request({operation:'complete_workout',sessionId,expectedSessionRevision:5})
  const {createSessionHandlers}=await import('../lib/training/session-http')
  const handlers=createSessionHandlers({enabled:()=>true,principal:async()=>owner,service:()=>svc})
  const response=await handlers.POST(new Request('https://synthetic.example/api/training/session',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(complete)}))
  assert.equal(response.status,200)
  assert.deepEqual(await svc.write(owner,complete),await response.json())
  assert.equal((await svc.results(owner,sessionId)).sessionRpe,null)
  await assert.rejects(svc.write(owner,check(0,3)))
  assert.deepEqual(await saved(),[false,true])
})
