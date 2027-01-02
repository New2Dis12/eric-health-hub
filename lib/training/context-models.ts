import { z } from 'zod'

export const contextDate = z.iso.date().refine(date => date >= '1901-01-01' && date <= '9998-12-31')
export const coachingWeekStart = contextDate.refine(date => new Date(date+'T12:00:00Z').getUTCDay() <= 1,
  'Use Sunday for coaching weeks; Monday is supported for legacy weeks')
export const contextInput = z.strictObject({ date: contextDate.optional() })
export const exerciseKey = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
const target = z.strictObject({
  value: z.number().positive().max(2000),
  unit: z.enum(['lb', 'kg', 'mph', 'km/h']),
})
const dose = z.strictObject({
  sets: z.number().int().min(1).max(50).nullable(),
  reps: z.number().int().min(1).max(500).nullable(),
  durationSeconds: z.number().int().min(1).max(86400).nullable(),
  target: target.nullable(),
})
const text = z.string().trim().min(1).max(400)
const range = z.strictObject({ min: z.number().nonnegative(), max: z.number().nonnegative() })
  .refine(value => value.min <= value.max)
const rpe = z.strictObject({ min: z.number().min(0).max(10), max: z.number().min(0).max(10) })
  .refine(value => value.min <= value.max)
export const workoutOverview = z.strictObject({
  rationale: text.nullable(),
  expectedDurationMinutes: z.strictObject({
    min: z.number().int().min(1).max(1440),
    max: z.number().int().min(1).max(1440),
  }).refine(value => value.min <= value.max).nullable(),
  rpe: rpe.nullable(),
})

// The service binds these optional approved values to the generated plan ID.
export const weeklyOverview = z.strictObject({
  title: z.string().trim().min(1).max(120).optional(),
  objective: text.optional(),
  expectedDurationMinutes: workoutOverview.shape.expectedDurationMinutes.unwrap().optional(),
  intensity: z.string().trim().min(1).max(100).optional(),
  rationale: text.optional(),
})
export type WeeklyOverview = z.infer<typeof weeklyOverview>

const metricUnits = [
  ['speed', ['mph', 'km/h', 'm/s']],
  ['pace', ['sec/km', 'sec/mi']],
  ['distance', ['m', 'km', 'mi']],
  ['power', ['W']],
  ['rowing_split', ['sec/500m']],
  ['stroke_rate', ['spm']],
  ['cycling_cadence', ['rpm']],
] as const

const benchmarkMetricTarget = z.strictObject({
  metric: z.enum(['speed', 'pace', 'distance', 'power', 'rowing_split', 'stroke_rate', 'cycling_cadence']),
  unit: z.enum(['mph', 'km/h', 'm/s', 'sec/km', 'sec/mi', 'm', 'km', 'mi', 'W', 'sec/500m', 'spm', 'rpm']),
  range: range.nullable(),
}).refine(value => metricUnits.some(([metric, units]) =>
  metric === value.metric && (units as readonly string[]).includes(value.unit)), 'Metric and unit must agree')

const inclineTarget = z.strictObject({
  metric: z.literal('incline'), unit: z.literal('%'),
  range: range.refine(value => value.max <= 100).nullable(),
})
const resistanceTarget = z.strictObject({
  metric: z.literal('resistance'), unit: z.enum(['%', 'level']), range: range.nullable(),
}).refine(({ unit, range }) => !range || (unit === '%' ? range.max <= 100 :
  Number.isInteger(range.min) && Number.isInteger(range.max) && range.max <= 1000),
'Resistance must use bounded percentages or whole device levels')

export const metricTarget = z.union([benchmarkMetricTarget, inclineTarget, resistanceTarget])
const targetsMatchModality = (targets: MetricTarget[], modality: string) => targets.every(({ metric }) =>
  (metric !== 'incline' || modality === 'run') && (metric !== 'resistance' || modality === 'bike'))
const segment = z.strictObject({
  phase: z.enum(['warmup', 'work', 'recovery', 'transition', 'cooldown']),
  modality: z.enum(['run', 'row', 'bike', 'ski', 'strength', 'mobility', 'other']),
  label: text,
  durationSeconds: z.number().int().min(1).max(86400).nullable(),
  targets: z.array(metricTarget).max(8),
  rpe: rpe.nullable(),
  strength: dose.extend({ loadBasis: z.enum(['total', 'per_hand', 'added', 'bodyweight', 'unverified']) }).optional(),
}).refine(({ modality, targets }) => targetsMatchModality(targets, modality),
  'Incline requires running and resistance requires cycling')
const handoffNote = z.string().trim().min(1).max(240)
const coachingHandoff = z.strictObject({
  reviewedWeekStartsOn: coachingWeekStart,
  observations: z.array(handoffNote).max(4),
  assessment: handoffNote,
  constraintsAndIntent: z.array(handoffNote).max(4),
  approvedDecisions: z.array(z.strictObject({
    nextExposure: handoffNote,
    action: z.enum(['progress','hold','regress','calibrate']),
    rationale: handoffNote,
  })).max(5),
  pendingIdeas: z.array(handoffNote).max(3),
  questionsOrEvidenceGaps: z.array(handoffNote).max(4),
  evidenceReferences: z.array(z.string().trim().min(1).max(120)).max(8),
})
export type CoachingHandoff = z.infer<typeof coachingHandoff>
export const blockMethodology = z.strictObject({
  coachingHandoff: coachingHandoff.optional(),
  weeklyStructure: z.array(z.strictObject({
    weekday: z.number().int().min(1).max(7),
    slots: z.array(text).min(1).max(8),
  })).max(7),
  progressionRules: z.array(text).max(12),
  sourceReferences: z.array(text).max(12),
})
export const savedMethodology = blockMethodology.safeExtend({
  strategicBlockId: z.uuid().optional(),
  overviews: z.record(z.uuid(), weeklyOverview).optional(),
})
export const benchmarkPerformance = dose.extend({
  targets: z.array(benchmarkMetricTarget).max(8).optional(),
  rpe: rpe.optional(),
}).refine(value => Object.values(value).some(part => part !== null && part !== undefined))
const repRange = z.strictObject({ min: z.number().int().min(1).max(500), max: z.number().int().min(1).max(500) })
    .refine(value => value.min <= value.max)
const workingSet = z.strictObject({
  ordinal: z.number().int().min(1).max(50),
  reps: dose.shape.reps.optional(),
  repsRange: repRange.optional(),
  target: z.strictObject({value:z.number().min(0).max(2000),unit:z.enum(['lb','kg'])}).optional(),
  rpe: rpe.optional(),
  restSeconds: z.number().int().min(0).max(3600).optional(),
  durationSeconds: dose.shape.durationSeconds.optional(),
}).refine(row => !(row.reps != null && row.repsRange), 'Supply exact reps or a range')
export type WorkingSet = z.infer<typeof workingSet>

export const prescriptionExercises = z.array(dose.extend({
  key: exerciseKey,
  // Declared once, on the first member. Positions use the same 1-based
  // session-local coordinate system as the saved prescription reader.
  supersetPositions: z.array(z.number().int().min(1).max(24)).min(2).max(24).optional(),
  variant: z.string().trim().min(1).max(120).optional(),
  sideSeconds:z.number().int().min(1).max(43200).optional(),
  performanceContext: z.enum(["training","recovery","event"]).optional(),
  name: z.string().trim().min(1).max(100),
  restSeconds: z.number().int().min(0).max(3600).nullable(),
  notes: text.nullable(),
  rpe: rpe.optional(),
  repsRange: repRange.optional(),
  workingSets: z.array(workingSet).min(1).max(50).optional(),
  loadBasis: z.enum(['total', 'per_hand', 'added', 'bodyweight', 'unverified']).optional(),
  optional: z.boolean().optional(),
  equipment: text.optional(),
  comparisonContext: text.optional(),
  sourceReferences: z.array(text).max(8).optional(),
  warmups: z.array(segment).max(8).optional(),
  intervalBlocks: z.array(z.strictObject({
    repeat: z.number().int().min(1).max(30),
    segments: z.array(segment).min(1).max(12),
  })).max(8).optional(),
  targets: z.array(metricTarget).max(8).optional(),
  adjustments: z.array(z.strictObject({
    condition: text,
    action: text,
    substitution: z.strictObject({ exerciseKey, name: text, equipment: text }).optional(),
  })).max(8).optional(),
}).refine(exercise => !exercise.workingSets || (
  exercise.sets === exercise.workingSets.length && exercise.workingSets.every((row,i)=>row.ordinal === i+1) &&
  exercise.reps == null && !exercise.repsRange && !exercise.target && !exercise.rpe &&
  exercise.restSeconds == null && exercise.durationSeconds == null && !exercise.intervalBlocks?.length &&
  !exercise.targets?.length && exercise.workingSets.every(row=>!row.target || !!exercise.loadBasis)
), 'workingSets must match sets in ordinal order. Specify doses on rows only and a common loadBasis for loads.')).min(1).max(24)
  .superRefine((exercises, ctx) => {
    let through = 0
    for (const [index, leader] of exercises.entries()) {
      const members = leader.supersetPositions
      if (!members) continue
      // Contiguous order keeps every nonmember in its approved position.
      if (index < through || members.some((position, offset) => {
        const e = exercises[position - 1]
        return position !== index + offset + 1 || !e?.sets || !!e.intervalBlocks?.length ||
          !!e.targets?.length || e.target?.unit === 'mph' || e.target?.unit === 'km/h'
      })) {
        ctx.addIssue({ code: 'custom', path: [index, 'supersetPositions'],
          message: 'List consecutive ordered strength positions once on the first member, without overlap.' })
      }
      through = index + members.length
    }
  })

export function prescriptionExercisesFor(kind: string) {
  return prescriptionExercises.refine(exercises=>exercises.every(e=>e.sideSeconds===undefined ||
    (kind==='mobility' && !e.intervalBlocks?.length && e.durationSeconds===2*e.sideSeconds)),
    'Mobility duration must include both sides per round')
  .refine(exercises => exercises.every(leader =>
    !leader.supersetPositions || leader.supersetPositions.every(position => {
      const e = exercises[position - 1]
      return e && (kind === 'strength' || !!e.workingSets || e.reps != null || !!e.repsRange)
    })), 'Supersets require loggable strength exercises')
  .refine(exercises => exercises.every(exercise =>
    !exercise.targets || targetsMatchModality(exercise.targets, kind)),
  'Steady incline requires a running workout and steady resistance requires a cycling workout')
}

export type Segment = z.infer<typeof segment>
export type MetricTarget = z.infer<typeof metricTarget>
export type Dose = z.infer<typeof dose>

export function localTrainingDate(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(instant)
  const get = (type: string) => parts.find(part => part.type === type)?.value
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function moveTrainingDate(date: string, days: number) {
  const instant = new Date(date + 'T12:00:00Z')
  instant.setUTCDate(instant.getUTCDate() + days)
  return instant.toISOString().slice(0, 10)
}

export function trainingWeek(date: string, firstDay: 0 | 1 = 0) {
  const offset = (new Date(date + 'T12:00:00Z').getUTCDay() + 7 - firstDay) % 7
  return Array.from({ length: 7 }, (_, i) => moveTrainingDate(date, i - offset))
}
