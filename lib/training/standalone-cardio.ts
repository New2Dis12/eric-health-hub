import { instructionOnly } from './executable'
import type {SessionSnapshot} from './session'

type Prescription = Pick<SessionSnapshot, 'kind' | 'exercises'>
type Sport = 'run' | 'bike' | 'row'
function supported(kind:string): kind is Sport {
  return kind === 'run' || kind === 'bike' || kind === 'row'
}

/** A declared sport, or consistently typed interval blocks on an "other" plan. */
export function standaloneCardio(prescription:Prescription|null): Sport|null {
  if (!prescription || !prescription.exercises.length) return null
  const {kind, exercises} = prescription
  if (!supported(kind) && kind !== 'other') return null
  let sport = supported(kind) ? kind : null
  for (const exercise of exercises) {
    if (exercise.workingSets || exercise.sets != null || exercise.reps != null || exercise.repsRange ||
        (exercise.loadBasis != null && exercise.loadBasis !== 'unverified') ||
        exercise.target?.unit === 'kg' || exercise.target?.unit === 'lb') return null
    const blocks = exercise.intervalBlocks ?? []
    if (kind === 'other' && !blocks.some(block=>block.segments.length)) return null
    for (const segment of [...(exercise.warmups ?? []), ...blocks.flatMap(block=>block.segments)]) {
      if (instructionOnly(segment)) continue
      if (!supported(segment.modality) || segment.strength || (sport && sport !== segment.modality)) return null
      sport = segment.modality
    }
  }
  return sport
}

/** Input is the selected day's cards. Order main workouts before the stable mobility group. */
export function dailyCardOrder<T extends {kind:string; prescription:{exercises:Prescription['exercises']}|null}>(cards:T[]):T[] {
  const cardio:T[] = [], strength:T[] = []
  const eligible = cards.map(card=>{
    if (card.kind === 'strength') strength.push(card)
    else if (card.prescription ? standaloneCardio({kind:card.kind,exercises:card.prescription.exercises}) : supported(card.kind)) cardio.push(card)
    else return false
    return true
  })
  const ordered = [...cardio,...strength]
  let index = 0
  const main = cards.map((card,i)=>eligible[i] ? ordered[index++] : card)
  // Only an explicitly separate mobility session moves. Never inspect exercise text.
  return [...main.filter(c=>c.kind!=='mobility'), ...main.filter(c=>c.kind==='mobility')]
}
