import 'server-only'
import { z } from 'zod'
import { ApiError } from '@/lib/private-api'
import { assertTrainingAccess, type TrainingPrincipal } from './auth'
import { measurementSchema } from './models'
import { logFields, strengthActual } from './logging-models'
import { trainingService, type createTrainingService } from './service'

// Use the same RLS-enforced service, validated command and durable idempotency ledger as the browser API.
export const actualsPage = z.strictObject({
  sessionId: z.uuid().optional(),
  plannedSessionId: z.uuid().optional(),
  reviewOffset: z.number().int().nonnegative().optional(),
  prescriptionOffset: z.number().int().min(0).max(24).optional(),
  sourceEvidenceId: z.uuid().optional(),
  history: z.boolean().default(false),
  limit: z.number().int().min(1).max(50).default(25),
  offset: z.number().int().min(0).max(10000).default(0),
})
export const actualsWrite = z.strictObject({
  idempotencyKey: z.uuid(),
  reason: z.string().trim().min(1).max(500),
  sessionId: logFields.sessionId,
  expectedSessionRevision: logFields.expectedSessionRevision,
  expectedItemRevision: logFields.expectedItemRevision,
  item: z.discriminatedUnion('kind', [
    z.strictObject({kind:z.literal('strength_set'),occurrenceId:z.uuid(),setOrdinal:z.number().int().min(1).max(50),actual:strengthActual}),
    z.strictObject({kind:z.literal('exercise_note'),occurrenceId:z.uuid(),notes:z.string().max(4000)}),
    z.strictObject({kind:z.literal('workout_note'),notes:z.string().max(4000)}),
  ]),
})
export const confirmedMeasurement = z.strictObject({
  ownerConfirmed: z.literal(true), measurement: measurementSchema, idempotencyKey: z.uuid(),
  reason: z.string().trim().min(1).max(500),
})
type Service = ReturnType<typeof createTrainingService>
export function createMcpTrainingActuals(service: () => Service = trainingService) {
  return {
    async recordMeasurement(principal: TrainingPrincipal, input: z.infer<typeof confirmedMeasurement>) {
      assertTrainingAccess(principal, 'training.read')
      assertTrainingAccess(principal, 'training.write')
      if (process.env.STUNNA_ENABLED !== 'true') throw new ApiError(404,'Not found')
      const {measurement,reason,idempotencyKey} = confirmedMeasurement.parse(input)
      const training = service()
      const receipt = await training.write(principal,{operation:'record_observation',measurement,reason,idempotencyKey})
      if (!receipt.measurementId) throw new ApiError(409,'Measurement receipt unavailable')
      return training.measurement(principal,receipt.measurementId)
    },
    async read(principal: TrainingPrincipal, input: z.infer<typeof actualsPage>) {
      assertTrainingAccess(principal, 'training.read')
      if (process.env.STUNNA_ENABLED !== 'true') throw new ApiError(404,'Not found')
      const page = actualsPage.parse(input)
      // A calendar returns a planned workout ID, whereas the results reader uses the
      // actual-session ID. Resolve only the authenticated athlete's existing session.
      if ((page.sessionId === undefined) === (page.plannedSessionId === undefined)) throw new ApiError(400, 'Supply exactly one workout identifier')
      const sessionId = page.plannedSessionId
        ? (await service().workout(principal, page.plannedSessionId))?.id
        : page.sessionId
      if (!sessionId) throw new ApiError(404, 'Saved session not found')
      let result=await service().results(principal,sessionId,page.history,page.limit,page.offset,page.reviewOffset)
      // A legacy entry page must remain retrievable even when almost full.
      // Explicit review requests can use limit=1 independently of entry paging.
      if (page.reviewOffset===undefined && result.reviewedSets && Buffer.byteLength(JSON.stringify(result))>128*1024) {
        result={...result,reviewedSets:undefined,nextReviewOffset:0}
      }
      const sources=result.sourceResult
      if (page.sourceEvidenceId && !sources?.evidence.some(source=>source.id===page.sourceEvidenceId))
        throw new ApiError(404,'Evidence revision is not current for this workout')
      // A page of log entries can shrink independently of FIT evidence. Large pairs
      // return both summaries and allow each immutable current revision to be inspected.
      if (sources && (page.sourceEvidenceId || (sources.evidence.length>1 && Buffer.byteLength(JSON.stringify(result))>128*1024))) {
        const evidence=sources.evidence.map(source=>{
          if (source.id===page.sourceEvidenceId) return source
          const {sensors,coverage}=source.evidence
          return {...source,detailOmitted:true,evidence:{...source.evidence,laps:[],sensors:{...sensors,samples:[],sampleFields:[]},
            coverage:{...coverage,warnings:[...coverage.warnings,'Saved lap and sensor detail omitted from this response. Request sourceEvidenceId equal to this evidence revision ID.']}}}
        })
        result={...result,sourceResult:{...sources,evidence}}
      }
      // The entry cursor and legacy working-set list retain their existing
      // meanings. Page only the additive mapping if it would exceed the wire cap.
      if (result.exercisePrescriptions) {
        const start=page.prescriptionOffset ?? 0
        const available=result.exercisePrescriptions.slice(start)
        for (let count=available.length; count>=Math.min(1,available.length); count--) {
          const next=start+count
          const response={...result,exercisePrescriptions:available.slice(0,count),
            ...(count<available.length && {nextPrescriptionOffset:next})}
          if (Buffer.byteLength(JSON.stringify(response))<=128*1024) {
            return response
          }
        }
      }
      return result
    },
    async write(principal: TrainingPrincipal, input: z.infer<typeof actualsWrite>) {
      assertTrainingAccess(principal, 'training.write')
      if (process.env.STUNNA_ENABLED !== 'true') throw new ApiError(404,'Not found')
      const parsed = actualsWrite.parse(input)
      return service().write(principal,{...parsed,operation:'log_workout'})
    },
  }
}
