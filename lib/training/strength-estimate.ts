// Evidence supplied by the caller must come from the actual working set.
// An RPE observation is usable only when its recorded scale has RIR semantics.
export type ActualEffort = {scale:'rir'|'lifting-rpe-rir'|'unknown'; value:number}
export const strengthModelVersion='nuzzo-rir-v2'
export type StrengthPolicy = 'nuzzo-rir-v1' | typeof strengthModelVersion
export function effectiveRepetitions(reps:number|null, effort:ActualEffort|null) {
  if(reps===null || !Number.isInteger(reps) || reps<1 || !effort ||
     effort.scale==='unknown' || !Number.isFinite(effort.value)) return null
  const rir=effort.scale==='rir'?effort.value:10-effort.value
  if(rir<0 || rir>3)return null
  return {reps,rir,effectiveReps:reps+rir,effort}
}

// Published mean repetitions at 95, 90, 85, 80, 75 and 70 percent 1RM.
// Nuzzo et al., Sports Medicine (2024), figures 2–4, pp. 308–310.
const knots = {
  general: [3.28, 4.94, 7.15, 9.75, 12.37, 14.80],
  bench: [2.59, 4.11, 6.23, 8.82, 11.51, 14.08],
  legPress: [7.04, 8.69, 10.69, 13.05, 15.79, 18.96],
} as const
export type Curve = keyof typeof knots
export function loadFraction(model:Curve, reps:number) {
  const points=knots[model]
  const upper = model === 'legPress' ? 12 : points[points.length - 1]
  if (!Number.isFinite(reps) || reps < points[0] || reps > upper) return null
  for(let i=1;i<points.length;i++){
    if(reps<=points[i]){
      const t=(reps-points[i-1])/(points[i]-points[i-1])
      return (95-5*(i-1+t))/100
    }
  }
  return null
}

const compound = new Set(['incline-barbell-press','back-squat','barbell-back-squat','front-squat','barbell-front-squat','standing-overhead-press',
  'standing-barbell-overhead-press','barbell-overhead-press','barbell-row','romanian-deadlift','barbell-romanian-deadlift',
  'conventional-deadlift','barbell-deadlift','barbell-hip-thrust'])
export function selectCurve(key:string,equipment:unknown):Curve|null {
  const apparatus=typeof equipment==='string'?equipment.trim().toLowerCase():''
  if(['leg-press','machine-leg-press'].includes(key) && (!apparatus || /leg press|machine|sled/.test(apparatus)))return 'legPress'
  if(apparatus && !/^(barbell|olympic barbell|straight bar)$/.test(apparatus))return null
  if(['bench-press','barbell-bench-press','flat-barbell-bench-press'].includes(key))return 'bench'
  return compound.has(key)?'general':null
}
export function estimateWorkingSet(
  model: Curve | null,
  reps: number | null,
  load: { value: number; unit: string; basis: string } | null,
  effort: ActualEffort | null,
  policy: StrengthPolicy = model === 'legPress' ? 'nuzzo-rir-v1' : strengthModelVersion,
) {
  if (!model || load?.basis !== 'total' || !['lb', 'kg'].includes(load.unit) ||
      !Number.isFinite(load.value) || load.value <= 0) return null
  const adjustment = effectiveRepetitions(reps, effort)
  if (!adjustment || (policy === 'nuzzo-rir-v1' && adjustment.effectiveReps > 12)) return null

  // Subtracting a decimal RPE from 10 can place an exact lower knot just
  // below its boundary. Match the original RPE exactly, without a tolerance
  // or rounding any previously eligible observation.
  const lower = knots[model][0]
  if (policy === strengthModelVersion && adjustment.effectiveReps < lower &&
      adjustment.effort.scale === 'lifting-rpe-rir' && adjustment.effort.value === 10 + adjustment.reps - lower)
    adjustment.effectiveReps = lower

  const fraction = loadFraction(model, adjustment.effectiveReps)
  return fraction === null ? null : { version: policy, model, load, adjustment, fraction, value: load.value / fraction }
}
