import type { Workout } from './workout-summary'

export const dedicated = new Set(['mobility','yoga','stretching','hip-mobility','lower-body-mobility','upper-body-mobility','full-body-mobility'])
const movements=new Set([
  'open-book','open-books','thoracic-rotation','thoracic-rotations','thread-the-needle',
  'kneeling-bench-lat-stretch','doorway-pec-stretch','pec-stretch','shoulder-stretch',
  'wall-slide','wall-slides','cat-cow','hip-flexor-stretch','hamstring-stretch','calf-stretch',
])
const label=/^(.+?)\s+(?:\+|plus)\s+(\d{1,3})\s*min(?:ute)?s?\s+mobility$/i

type Rows = NonNullable<Workout['prescription']>['exercises'] | import('./session').SessionSnapshot['exercises']

// Both proposed and saved exercises use one-based positions in prescription order.
function timedSuffix(name:string,rows:Rows) {
  const match=name.trim().match(label)
  if(!match) return
  const [,title,value]=match
  const minutes=Number(value)
  const grouped=new Set(rows.flatMap(e=>e.supersetPositions??[]))
  let start=rows.length, seconds=0
  while(start>0) {
    const e=rows[start-1]
    if(!movements.has(e.key) || !e.sets || !e.durationSeconds || e.reps!=null || e.repsRange ||
      e.target || e.targets?.length || e.workingSets?.length || e.intervalBlocks?.length ||
      e.warmups?.length || grouped.has(start) || e.supersetPositions || e.optional ||
      e.performanceContext==='recovery' || (e.loadBasis && !['bodyweight','unverified'].includes(e.loadBasis))) break
    seconds+=e.sets*e.durationSeconds
    start--
  }
  if(!start || !seconds || seconds!==minutes*60) return
  const main=rows.slice(0,start)
  if(!main.some(e=>e.reps || e.repsRange || e.target || e.workingSets?.length)) return

  return {start,title,minutes}
}

export const mobilityGuidance = 'Publish dedicated mobility against a separate mobility plan ID. If missing, obtain approval for a separate weekly slot first. Keep mobility out of strength exercises, duration and completion.'

export function hasDedicatedMobility(title:string,rows:Rows) {
  if (timedSuffix(title,rows)) return true
  const grouped=new Set(rows.flatMap(e=>e.supersetPositions??[]))
  return rows.some((e,i)=>{
    if (grouped.has(i+1) || e.optional || e.performanceContext==='recovery' ||
        e.reps!=null || e.repsRange || e.target || e.targets?.length || e.workingSets?.length ||
        e.warmups?.length || (e.loadBasis && !['bodyweight','unverified'].includes(e.loadBasis))) return false
    const segments=e.intervalBlocks?.flatMap(b=>b.segments)??[]
    if (!segments.length) return dedicated.has(e.key) && !!e.durationSeconds
    return !e.sets && segments.every(s=>s.phase==='work' && s.modality==='mobility' && s.durationSeconds && !s.strength)
  })
}

// A legacy overview projection only. The original positions, session and player stay intact.
export function timedMobility(workout:Workout) {
  const p=workout.prescription
  if(!p || workout.kind!=='strength') return
  const suffix=timedSuffix(p.title,p.exercises)
  if (!suffix) return
  const {start,title,minutes}=suffix
  const main=p.exercises.slice(0,start)
  const range=p.overview?.expectedDurationMinutes
  const total=range && range.min>minutes && (range.min===range.max ? String(range.min) : range.min+'\\s*[-–]\\s*'+range.max)
  const inclusive=total && new RegExp('\\(\\s*'+total+'\\s*min(?:ute)?s?\\s+total\\s*\\)','i')
  const intent=workout.intent
  const separate=range && inclusive && [intent?.objective,workout.purpose,p.overview?.rationale,intent?.rationale]
    .some(s=>s && inclusive.test(s))
  const phrase=new RegExp('\\s+(?:\\+|plus)\\s+'+minutes+'\\s*min(?:ute)?s?\\s+(?:(?:shoulder|shoulders|thoracic|hip|hips|and|upper|lower|body|spine|back|ankle|&)[ -]+){0,6}mobility\\b','i')
  function clean(s:string) {
    const text=s.replace(phrase,'')
    return (separate && inclusive ? text.replace(inclusive,'').replace(/ +([.,])/g,'$1') : text).trim() || s
  }
  const duration=separate ? {min:range.min-minutes,max:range.max-minutes} : undefined
  const overview=p.overview
  const lift:Workout={...workout,purpose:clean(workout.purpose),
    intent:intent && {...intent,title:intent.title && clean(intent.title),objective:intent.objective && clean(intent.objective),
      rationale:intent.rationale && clean(intent.rationale)},
    prescription:{...p,title,exercises:main,overview:overview && {...overview,
      expectedDurationMinutes:duration??overview.expectedDurationMinutes,
      rationale:overview.rationale && clean(overview.rationale)}}}
  const block={...workout,prescription:{...p,title:minutes+' min mobility',exercises:p.exercises.slice(start)}}
  return {lift,block,shared:!duration}
}
