import { timedMobility } from './timed-mobility'
import { standaloneCardio } from './standalone-cardio'
import type { Workout } from './workout-summary'

type Exercise = NonNullable<Workout['prescription']>['exercises'][number]
type Block = NonNullable<Exercise['intervalBlocks']>[number]
type Card = { workout:Workout; shared?:boolean; parent?:string; timed?:boolean }
const work = (s:Block['segments'][number]) => s.phase==='work' && s.modality==='mobility'

// Structured keys only. Free text, recovery effort and lift warm-ups are not classifications.
const dedicated = new Set(['mobility','yoga','stretching','hip-mobility','lower-body-mobility','upper-body-mobility','full-body-mobility'])
export function splitExercises(exercises:Exercise[]) {
  const main:Exercise[]=[], mobility:Exercise[]=[]
  for(const e of exercises) {
    const blocks=e.intervalBlocks ?? []
    const workSegments=blocks.flatMap(b=>b.segments).filter(s=>s.phase==='work')
    const ownDose=e.sets!=null || e.reps!=null || e.workingSets?.length || e.target || e.repsRange
    if(!blocks.length && dedicated.has(e.key) ||
       !ownDose && !e.warmups?.length && workSegments.length && blocks.every(b=>b.segments.every(work))) {
      mobility.push(e)
      continue
    }
    if(!workSegments.some(work)) {main.push(e); continue}
    const select=(move:boolean)=>blocks.map(b=>({...b,segments:b.segments.filter(s=>work(s)===move)})).filter(b=>b.segments.length)
    const kept=select(false)
    if(kept.length || ownDose || e.warmups?.length)
      main.push({...e,intervalBlocks:kept,durationSeconds:kept.length?null:e.durationSeconds})
    mobility.push({...e,intervalBlocks:select(true),warmups:[],sets:null,reps:null,repsRange:undefined,
      durationSeconds:null,target:null,restSeconds:null,targets:[],workingSets:undefined,adjustments:[],
      previous:null,loadBasis:undefined,rpe:undefined})
  }
  return {main,mobility}
}

export function daySections(workouts:Workout[]) {
  const sections:Record<'Cardio'|'Strength'|'Other'|'Mobility',Card[]>={Cardio:[],Strength:[],Other:[],Mobility:[]}
  for(const workout of workouts) {
    if(workout.kind==='mobility'||workout.recovery){sections.Mobility.push({workout});continue}
    const p=workout.prescription
    const {main,mobility}=splitExercises(p?.exercises??[])
    const timed=!mobility.length && timedMobility(workout)
    if(timed) {
      sections.Strength.push({workout:timed.lift,shared:timed.shared})
      sections.Mobility.push({workout:timed.block,parent:workout.id,timed:true})
      continue
    }
    const hasBoth=!!(mobility.length && main.length)
    if(p && mobility.length) {
      sections.Mobility.push({workout:{...workout,prescription:{...p,exercises:mobility}},
        parent:hasBoth?workout.id:undefined})
      if(!main.length) continue
    }
    const card=p && hasBoth?{...workout,prescription:{...p,exercises:main}}:workout
    const sport=['run','bike','swim','row'].includes(card.kind) ||
      (card.prescription && standaloneCardio({kind:card.kind,exercises:main}))
    sections[sport?'Cardio':card.kind==='strength'?'Strength':'Other'].push({workout:card,shared:hasBoth})
  }
  return sections
}
