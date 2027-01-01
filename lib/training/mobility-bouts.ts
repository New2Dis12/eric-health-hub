import type {SessionSnapshot} from './session'
import type {LogEntry} from './logging-models'

type Movement = SessionSnapshot['exercises'][number]

function sideDuration(e:Movement) {
  if (e.sideSeconds) return e.sideSeconds
  // Legacy coaching text must begin with a complete, explicit dose agreeing with the pinned total.
  const match=e.notes?.trim().match(/^(\d+(?:\.\d+)?)\s*(s|secs?|seconds?|m|mins?|minutes?)\s*(?:(?:per|each)\s+|\/\s*)side\b(?:[.;,]|$)/i)
  if (!match || /\d/.test(e.notes!.trim().slice(match[0].length))) return
  const seconds=Number(match[1])*(/^m/i.test(match[2])?60:1)
  if (seconds>0 && Number.isInteger(seconds) && seconds*2===e.durationSeconds) return seconds
}

export function mobilityBouts(e:Movement) {
  const side=sideDuration(e)
  const rounds=e.sets ?? 1
  return Array.from({length:rounds*(side?2:1)},(_,i)=>({
    label:(rounds>1?'Round '+(Math.floor(i/(side?2:1))+1)+' · ':'')+(side?(i%2?'Right':'Left'):'Movement'),
    seconds:side ?? e.durationSeconds,
  }))
}

export function mobilityRows(snapshot:SessionSnapshot,entries:LogEntry[]) {
  // Warm-ups precede the main bout even though pinned exercise IDs are allocated first.
  return [...snapshot.occurrences].sort((a,b)=>a.exercise-b.exercise ||
    Number(b.type==='warmup')-Number(a.type==='warmup')).flatMap(o=>{
    const exercise=snapshot.exercises[o.exercise]
    const segmentRow=o.type!=='exercise'
    const interval=segmentRow && !!exercise.intervalBlocks?.length
    const segment=o.type==='warmup'?exercise.warmups?.[o.segment!]:
      exercise.intervalBlocks?.[o.block!]?.segments[o.segment!]
    if (segmentRow && !segment || !segmentRow && exercise.intervalBlocks?.length) return []
    const entry=entries.find(e=>e.occurrence_id===o.id && e.kind===(interval?'execution_check':'mobility_check'))
    const value=entry?.value
    const bouts=segment?[{label:segment.label??segment.phase,seconds:segment.durationSeconds}]:mobilityBouts(exercise)
    return bouts.map((bout,index)=>({...bout,index,interval,id:o.id,exercise,revision:entry?.revision??0,
      checked:!!(value && ('checks' in value?value.checks[index]:'checked' in value && value.checked))}))
  })
}
