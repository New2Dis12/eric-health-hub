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

import { daySections, splitExercises } from '../lib/training/day-overview'
import type { Workout } from '../lib/training/workout-summary'
test('mobility groups are stable across empty, rest, mobility only and completed days',()=>{
  const card=(kind:string,id:string)=>({kind,id,prescription:null} as Workout)
  const flow=card('mobility','plan')
  assert.deepEqual(daySections([]),{Cardio:[],Strength:[],Other:[],Mobility:[]})
  assert.equal(daySections([card('other','rest')]).Mobility.length,0)
  assert.equal(daySections([flow]).Mobility[0].workout,flow)
  const saved={...flow,id:'saved',recovery:{linked:false,title:'Yoga',minutes:20}}
  const sections=daySections([flow,card('strength','a'),saved,card('bike','b')])
  assert.deepEqual(sections.Mobility.map(c=>c.workout.id),['plan','saved'])
  assert.equal(sections.Cardio[0].workout.id,'b')
})
test('split only dedicated work, never infer by display name or overwrite repeated blocks',()=>{
  const move={phase:'work' as const,modality:'mobility' as const,label:'Flow',targets:[],durationSeconds:30,rpe:null}
  const warm={...move,phase:'warmup' as const}
  const run={...move,modality:'run' as const}
  const segments=[run,move,{...move,phase:'recovery' as const},{...move,phase:'cooldown' as const}]
  const base={position:1,name:'Yoga',sets:null,reps:null,restSeconds:null,target:null,notes:null,previous:null,key:'run',durationSeconds:null}
  const rows=[{...base,warmups:[warm],intervalBlocks:[{repeat:2,segments}]},{...base,position:2,key:'yoga'},{...base,position:3}]
  const {main,mobility}=splitExercises(rows)
  assert.deepEqual(main.map(e=>e.position),[1,3])
  assert.deepEqual(main[0].warmups,[warm])
  assert.deepEqual(main[0].intervalBlocks![0].segments,[run,...segments.slice(2)])
  assert.deepEqual(mobility.map(e=>e.position),[1,2])
  assert.deepEqual(mobility[0].intervalBlocks,[{repeat:2,segments:[move]}])
  assert.equal(segments.length,4)
})

test('only a complete documented timed suffix can leave the main lift',()=>{
  const lift={position:1,key:'press',name:'Press',sets:2,reps:5}
  const tail={position:2,key:'wall-slides',sets:2,durationSeconds:60}
  function project(rows:unknown[],title='Practice + 2 min mobility') {
    return daySections([{kind:'strength',id:'a',purpose:'Practice',prescription:{title,exercises:rows}} as Workout])
  }
  for(const key of ['wall-slides','thoracic-rotation','open-books','thread-the-needle','kneeling-bench-lat-stretch','doorway-pec-stretch']) {
    const result=project([lift,{...tail,key}])
    assert.equal(result.Mobility[0].parent,'a')
    assert.equal(result.Strength[0].shared,true)
  }
  for(const change of [{key:'plank'},{durationSeconds:30},{sets:null},{reps:4},{target:{value:2,unit:'kg'}},
    {loadBasis:'added'},{performanceContext:'recovery'},{warmups:[{}]},{workingSets:[{}]},{optional:true}])
    assert.equal(project([lift,{...tail,...change}]).Mobility.length,0)
  assert.equal(project([{...lift,supersetPositions:[1,2]},tail]).Mobility.length,0)
  assert.equal(project([tail,lift]).Mobility.length,0)
  assert.equal(project([lift,tail],'Practice').Mobility.length,0)
})
