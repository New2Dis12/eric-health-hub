// Offline one-exposure review. No database, network or publishing client.
import {readFileSync} from 'node:fs'
import { z } from 'zod'
import { benchmarkPerformance, contextDate } from '../lib/training/context-models'

const reference = z.string().trim().min(1).max(400)
const context = z.strictObject({
  exerciseKey:z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  comparisonContext:reference,
  equipment:reference,
  loadBasis:z.enum(['total','per_hand','added']),
  unit:z.enum(['lb','kg']),
})
const observed = context.extend({
  date:contextDate, sets:z.number().int().positive(), reps:z.number().int().positive(),
  load:z.number().positive(),
})
const evidence = z.strictObject({
  originalId:z.uuid(), originalSourceReference:reference, exposureReference:reference,
  observation:observed,
  corroboration:observed.extend({status:z.literal('completed'), exposureReference:reference, independentSourceReference:reference}),
  comparablePrescription:context,
})

export function reviewStrengthObservation(input:unknown) {
  const parsed=evidence.safeParse(input)
  const hold=(reason:string)=>({status:'unverified' as const,reason})
  if (!parsed.success) return hold('Requires a single completed exposure, two reviewed sources and explicit dose, date, equipment and load basis.')
  const {originalId,originalSourceReference,exposureReference,observation,corroboration,comparablePrescription}=parsed.data
  if ([originalSourceReference,exposureReference].includes(corroboration.independentSourceReference))
    return hold('Corroboration must refer to independent evidence.')
  if (exposureReference!==corroboration.exposureReference)
    return hold('Sources identify different exposures.')
  for (const field of observed.keyof().options) {
    if (observation[field]!==corroboration[field]) return hold('Evidence differs on '+field)
  }
  for (const field of context.keyof().options) {
    if (observation[field]!==comparablePrescription[field]) return hold('Comparison differs on '+field)
  }
  const performance=benchmarkPerformance.safeParse({sets:observation.sets,reps:observation.reps,
    target:{unit:observation.unit,value:observation.load},durationSeconds:null})
  if (!performance.success) return hold('Dose is outside the existing benchmark contract.')
  return {status:'candidate' as const,originalId,originalSourceReference,
    independentSourceReference:corroboration.independentSourceReference,sourceReference:exposureReference,
    exerciseKey:observation.exerciseKey, comparisonContext:observation.comparisonContext,
    date:observation.date, equipment:observation.equipment,loadBasis:observation.loadBasis,performance:performance.data}
}

// One local JSON mapping on stdin. Output belongs in the coordinator's private workspace.
if (require.main === module) {
  try {
    const result=reviewStrengthObservation(JSON.parse(readFileSync(0,'utf8')))
    process.stdout.write(JSON.stringify(result,null,2)+'\n')
    if (result.status==='unverified') process.exitCode=1
  } catch {
    process.stderr.write('Expected one JSON mapping on stdin.\n')
    process.exitCode=1
  }
}
