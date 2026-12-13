import {cardioContext} from './cardio/context'
import { z } from 'zod'
import { exerciseKey } from './context-models'
import { strengthActual, intervalActual, actualMetric } from './logging-models'

// One immutable source fact per set or interval, within the benchmark JSON limit.
// A source exposure is stable across document versions and distinct on two-a-days.
export const reference = z.string().trim().min(1).max(120)
export const disposition = z.enum(['completed', 'missed', 'skipped', 'rest', 'incomplete', 'planned', 'withdrawn'])
export const observation = z
  .strictObject({
    version: z.literal('actual-v1'),
    originalKey: exerciseKey,
    exposure: reference,
    cardio: cardioContext.optional(),
    ordinal: z.number().int().min(1).max(10000),
    equipment: reference.optional(),
    variant: reference.optional(),
    context: z.enum(['training', 'event', 'recovery', 'warmup']),
    status: disposition,
    precision: z.enum(['exact', 'range', 'approximate', 'summary']),
    set: strengthActual.omit({ source: true }).optional(),
    interval: z
      .strictObject({ metrics: z.array(actualMetric).max(8), rpe: z.number().min(0).max(10).nullable() })
      .optional(),
    evidence: reference.optional(),
    sessionRpe: z.number().min(0).max(10).optional(),
    exerciseRpe: z.number().min(0).max(10).optional(),
    revision: z.number().int().positive(),
    supersedes: z.uuid().optional(),
    anchor: z.enum(['recorded', 'chicago-noon']),
  })
  .refine(
    (v) =>
      (!v.cardio || !!v.interval) && Number(!!v.set) + Number(!!v.interval) <= 1 &&
      (v.precision === 'exact' ? !!(v.set || v.interval) : !!v.evidence && !v.set && !v.interval) &&
      (v.status === 'completed' || v.status === 'incomplete' || (!v.set && !v.interval)) &&
      (!v.interval || intervalActual.safeParse({ ...v.interval, source: 'user_reported' }).success) &&
      (v.revision === 1) === !v.supersedes,
    'Ambiguous or unsupported actual',
  )
