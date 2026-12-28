import assert from 'node:assert/strict'
import {test} from 'node:test'
import {dailyCardOrder, standaloneCardio} from '../lib/training/standalone-cardio'
import type {SessionSnapshot} from '../lib/training/session'

test('unverified metadata does not override strength doses, load targets or modality',()=>{
  const exercise:SessionSnapshot['exercises'][number]={key:'ride',name:'Ride',sets:null,reps:null,durationSeconds:600,target:null,
    restSeconds:null,notes:null,loadBasis:'unverified'}
  const snapshot:SessionSnapshot={title:'Synthetic ride',kind:'bike',purpose:'Fixture',overview:null,occurrences:[],exercises:[exercise]}
  assert.equal(standaloneCardio(snapshot),'bike')
  for(const kind of ['run','row','strength','other']) assert.notEqual(standaloneCardio({...snapshot,kind}),'bike')
  const exclusions:Partial<typeof exercise>[]=[{sets:1},{reps:5},{repsRange:{min:3,max:5}},{target:{value:10,unit:'kg'}},
    {target:{value:5,unit:'lb'}},{loadBasis:'per_hand'},{warmups:[{phase:'warmup',label:'Row',modality:'row',durationSeconds:120,targets:[],rpe:null}]}]
  for(const dose of exclusions) assert.equal(standaloneCardio({...snapshot,exercises:[exercise,{...exercise,...dose}]}),null)
})

test('only the selected day’s standalone cardio and strength card slots are reordered',()=>{
  const exercise={key:'fixture',name:'Fixture',sets:null,reps:null,durationSeconds:120,target:null,restSeconds:null,notes:null}
  const segment=(modality:'run'|'bike'|'row')=>({phase:'work' as const,label:'Work',modality,durationSeconds:120,targets:[],rpe:null})
  const interval=(...segments:ReturnType<typeof segment>[])=>({...exercise,intervalBlocks:[{repeat:1,segments}]})
  const card=(id:string,kind:string,exercises:SessionSnapshot['exercises'])=>({id,kind,prescription:{exercises}})
  const strength=card('lift','strength',[{...exercise,sets:3,reps:5,warmups:[segment('bike')]}])
  const secondStrength={...strength,id:'lift2'}
  const ambiguous=card('swim','other',[exercise])
  const mixed=card('multi','other',[interval(segment('bike'),segment('run'))])
  const run=card('run','run',[exercise])
  const bike=card('bike','bike',[{...exercise,loadBasis:'unverified'}])
  const row=card('row','other',[interval(segment('row'))])
  for(const cardio of [run,bike,row]){
    assert.deepEqual(dailyCardOrder([strength,cardio]),[cardio,strength])
    assert.deepEqual(dailyCardOrder([cardio,strength]),[cardio,strength])
  }
  const day=[strength,ambiguous,row,secondStrength,mixed,run,bike]
  const yoga={kind:'mobility',prescription:null,id:'yoga'}
  const stretch={...yoga,id:'stretch'}
  assert.deepEqual(dailyCardOrder([yoga,stretch]),[yoga,stretch])
  assert.deepEqual(dailyCardOrder([yoga,strength,stretch,run,mixed]),[run,strength,mixed,yoga,stretch])
  const before=structuredClone(day)
  const ordered=dailyCardOrder(day)
  assert.deepEqual(ordered.map(c=>c.id),['row','swim','run','bike','multi','lift','lift2'])
  assert.deepEqual(day,before)
  assert.ok(ordered.every(c=>day.includes(c)))
  assert.deepEqual(dailyCardOrder([row,bike,run]),[row,bike,run])
  assert.deepEqual(dailyCardOrder([strength]),[strength])
  assert.deepEqual(dailyCardOrder([strength,{kind:'run',prescription:null}]).map(c=>c.kind),['run','strength'])
})
