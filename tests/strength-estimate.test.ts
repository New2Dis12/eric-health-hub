import test from 'node:test'
import assert from 'node:assert/strict'
import {effectiveRepetitions} from '../lib/training/strength-estimate'
test('effective reps preserve recorded effort, its scale and half steps',()=>{
  assert.equal(effectiveRepetitions(6,{scale:'lifting-rpe-rir',value:8})?.effectiveReps,8)
  assert.equal(effectiveRepetitions(6,{scale:'rir',value:1.5})?.effectiveReps,7.5)
  assert.equal(effectiveRepetitions(9,{scale:'lifting-rpe-rir',value:7})?.effectiveReps,12)
})
test('unknown effort and out-of-domain working sets are ineligible',()=>{
  for(const reps of [0,-1,2.5,null])assert.equal(effectiveRepetitions(reps,{scale:'rir',value:0}),null)
  for(const value of [NaN,6.5,11])assert.equal(effectiveRepetitions(6,{scale:'lifting-rpe-rir',value}),null)
  assert.equal(effectiveRepetitions(10,{scale:'rir',value:2.5})?.effectiveReps,12.5)
  assert.equal(effectiveRepetitions(6,null),null)
  assert.equal(effectiveRepetitions(6,{scale:'unknown',value:10}),null)
})

import {estimateWorkingSet,loadFraction,selectCurve} from '../lib/training/strength-estimate'
test('Nuzzo figure means and inverse interpolation (unrounded)',()=>{
  assert.equal(loadFraction('bench',8.82),0.80)
  assert.equal(loadFraction('general',7.15),0.85)
  assert.equal(loadFraction('legPress',10.69),0.85)
  assert.equal(loadFraction('legPress',7.03),null)
  for (const [curve, first, last] of [['general',3.28,14.80],['bench',2.59,14.08]] as const) {
    assert.equal(loadFraction(curve,first),0.95)
    assert.equal(loadFraction(curve,last),0.70)
    assert.equal(loadFraction(curve,first-0.001),null)
    assert.equal(loadFraction(curve,last+0.001),null)
  }
  assert.equal(loadFraction('legPress',12.01),null)
  const estimate=estimateWorkingSet('bench',6,{value:205,unit:'lb',basis:'total'},{scale:'lifting-rpe-rir',value:8})!
  assert.ok(Math.abs(estimate.value-251.27780407)<1e-7)
  assert.ok(Math.abs(estimate.fraction-0.815830115830)<1e-12)
  assert.equal(selectCurve('bench-press','dumbbells'),null)
  assert.equal(selectCurve('band-row','band'),null)
  assert.equal(estimateWorkingSet('general',7,{value:30,unit:'lb',basis:'per_hand'},{scale:'rir',value:1}),null)
})
