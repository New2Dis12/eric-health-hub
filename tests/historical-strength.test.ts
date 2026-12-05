import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewStrengthObservation } from '../scripts/review-strength-observation'

const comparablePrescription={exerciseKey:'demo-press',comparisonContext:'Bench A / dumbbells per hand',equipment:'Bench A and dumbbells',unit:'kg',loadBasis:'per_hand'}
const observation={...comparablePrescription,date:'2026-08-04',sets:2,reps:4,load:12}
const input={originalId:'00000000-0000-4000-8000-000000000080',originalSourceReference:'synthetic:note',
  exposureReference:'synthetic:note:exposure-2',observation,comparablePrescription,
  corroboration:{...observation,status:'completed',exposureReference:'synthetic:note:exposure-2',independentSourceReference:'synthetic:independent-card'}}
test('one corroborated exposure produces a typed proposal and preserves both sources',()=>{
  const before=structuredClone(input)
  const result=reviewStrengthObservation(input)
  assert.equal(result.status,'candidate')
  assert.deepEqual(result.performance,{sets:2,reps:4,durationSeconds:null,target:{value:12,unit:'kg'}})
  assert.equal(result.originalSourceReference,input.originalSourceReference)
  assert.equal(result.sourceReference,input.exposureReference)
  assert.deepEqual(input,before)
})
test('unsupported, mixed, prescribed and incompatible evidence stays unverified',()=>{
  for(const change of [{equipment:'machine'},{unit:'lb'},{loadBasis:'total'},{date:'2026-08-05'},
    {sets:null},{exposureReference:'another-exposure'},{reps:[3,4]},{load:14},{status:'prescribed'},{independentSourceReference:input.originalSourceReference}]){
    assert.equal(reviewStrengthObservation({...input,corroboration:{...input.corroboration,...change}}).status,'unverified')
  }
  for(const change of [{exerciseKey:'another-key'},{equipment:'machine'},{comparisonContext:''},{loadBasis:'total'}]){
    assert.equal(reviewStrengthObservation({...input,comparablePrescription:{...comparablePrescription,...change}}).status,'unverified')
  }
})
