
import 'server-only'
import { mobilityGuidance } from './training/timed-mobility'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { supersetGuidance } from './training/executable'
import { ApiError } from '@/lib/private-api'
import { mcpResourceMetadataUrl } from '@/lib/mcp-resource'
import { readRecoveryRange } from '@/lib/oura-dashboard'
import { getOuraTestResultFromStore } from '@/lib/oura-data'
import { garminDateRange, getGarminActivities, getGarminActivityFit } from '@/lib/garmin'
import { getTrainingContext } from '@/lib/training/context'
import { readCardio,cardioFields } from '@/lib/training/cardio/read'
import { inventory, inventoryFields } from '@/lib/training/cardio/inventory'
import { createTrainingHistoryReader, historyFields } from '@/lib/training/history'
import { contextDate } from '@/lib/training/context-models'
import type { TrainingPrincipal } from '@/lib/training/auth'
import { confirmedMeasurement, actualsPage, actualsWrite, createMcpTrainingActuals } from '@/lib/training/mcp-actuals'
import { weeklyIntentFields, cancellationFields, approvedWorkoutFields } from '@/lib/training/models'
import {strategyFields} from '@/lib/training/strategy'
import { trainingService } from '@/lib/training/service'
import { sourceLinkInput } from '@/lib/training/source-evidence-models'
import { createMcpTrainingPublisher } from '@/lib/training/mcp-publishing'

const measurementSchema = z.object({
  value: z.number().nullable(),
  date: z.string().nullable(),
})

const summarySchema = {
  readinessScore: measurementSchema,
  sleepScore: measurementSchema,
  activityScore: measurementSchema,
  restingHeartRate: measurementSchema.extend({ unit: z.literal('bpm') }),
  retrievedAt: z.string(),
}

function errorResult(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] }
}

export function createEricHealthMcpServer(canReadGarmin = false, options: {
  canReadOura?: boolean
  trainingPrincipal?: TrainingPrincipal
  actualsAdapter?: ReturnType<typeof createMcpTrainingActuals>
  publishingAdapter?: ReturnType<typeof createMcpTrainingPublisher>
  historyReader?: ReturnType<typeof createTrainingHistoryReader>
} = {}) {
  const server = new McpServer({ name: 'eric-health-hub', version: '0.1.0' })

  if (options.canReadOura !== false) server.registerTool(
    'get_oura_summary',
    {
      title: 'Get Oura summary',
      description:
        "Returns Eric's latest Oura readiness score, sleep score, activity score, and resting heart rate, with the date of each measurement. Supply dateRange for up to 31 inclusive Chicago calendar days. In range mode the summary fields are the latest available observations inside the range. Null means unavailable.",
      inputSchema: { dateRange:z.strictObject({startDate:z.iso.date(),endDate:z.iso.date()}).optional() },
      outputSchema: {...summarySchema, history:z.object({
        status:z.string(), checks:z.array(z.object({name:z.string(),status:z.number()})),
        fields:z.record(z.string(),z.object({unit:z.string(),source:z.string()})),
        days:z.array(z.object({day:z.string(), readinessScore:z.number().nullable(),sleepScore:z.number().nullable(),
          activityScore:z.number().nullable(),restingHeartRate:z.number().nullable(),hrv:z.number().nullable(),
          sleepDuration:z.number().nullable(),sleepEfficiency:z.number().nullable()})).max(31),
      }).optional()},
      annotations: {
        title: 'Get Oura summary',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({dateRange}) => {
      if (dateRange) {
        try {
          const {days,status,checks,checkedAt}=await readRecoveryRange(dateRange.startDate,dateRange.endDate)
          if (!checkedAt) return errorResult('Oura historical data unavailable. Check the connection and retry.')
          const latest=(key:'readinessScore'|'sleepScore'|'activityScore'|'restingHeartRate')=>{
            const row=days.slice().reverse().find(d=>d[key]!==null)
            return {value:row?.[key]??null,date:row?.day??null}
          }
          const fields={
            readinessScore:{unit:'score/100',source:'daily_readiness.score'},sleepScore:{unit:'score/100',source:'daily_sleep.score'},
            activityScore:{unit:'score/100',source:'daily_activity.score'},restingHeartRate:{unit:'bpm',source:'sleep.lowest_heart_rate'},
            hrv:{unit:'ms',source:'sleep.average_hrv'},sleepDuration:{unit:'s',source:'sleep.total_sleep_duration'},
            sleepEfficiency:{unit:'%',source:'sleep.efficiency'},
          }
          const summary={readinessScore:latest('readinessScore'),sleepScore:latest('sleepScore'),activityScore:latest('activityScore'),
            restingHeartRate:{...latest('restingHeartRate'),unit:'bpm' as const},retrievedAt:checkedAt,history:{days,status,checks,fields}}
          const text=JSON.stringify(summary)
          if (Buffer.byteLength(text)>64*1024) return errorResult('Reduce the historical date range.')
          return {structuredContent:summary,content:[{type:'text' as const,text}]}
        } catch {return errorResult('Use a valid range of 1 to 31 days ending no later than today, or retry the Oura connection.')}
      }
      const result = await getOuraTestResultFromStore()

      if (result.status === 'not_connected') {
        return errorResult('Oura is not connected. Connect Oura from the Eric Health Hub homepage first.')
      }
      if (result.status === 'unauthorized') {
        return errorResult('Oura authorization has expired or was revoked. Reconnect Oura from the Eric Health Hub homepage.')
      }
      if (result.status === 'error') return errorResult(result.message)

      const { sample } = result
      const summary = {
        readinessScore: { value: sample.readinessScore, date: sample.readinessDay },
        sleepScore: { value: sample.sleepScore, date: sample.sleepDay },
        activityScore: { value: sample.activityScore, date: sample.activityDay },
        restingHeartRate: { value: sample.restingHeartRate, date: sample.restingHeartRateDay, unit: 'bpm' as const },
        retrievedAt: result.checkedAt,
      }

      return {
        structuredContent: summary,
        content: [{ type: 'text' as const, text: JSON.stringify(summary, null, 2) }],
      }
    },
  )

  // Garmin is disabled until MCP authentication is configured.
  if (process.env.GARMIN_MCP_ENABLED === 'true' && canReadGarmin) {
    server.registerTool(
      'get_garmin_activities',
      {
        title: 'Get Garmin activities',
        description: 'List recent Garmin workouts, supply dateRange for a page of up to 31 local calendar days (continue with nextOffset), or supply an activityId from the list to download and decode original FIT telemetry on demand. Returns timestamp, heart rate, speed, pace, cadence, power, distance, running dynamics and native FIT laps when recorded. Sample and lap pages are independently bounded; use nextStartSeconds and nextLapStartIndex to continue.',
        inputSchema: {
          limit: z.number().int().min(1).max(50).default(20),
          dateRange: garminDateRange.optional(),
          activityId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()
            .describe('When supplied, retrieve FIT telemetry for this activity instead of listing workouts.'),
          everySeconds: z.number().int().min(1).max(300).default(1)
            .describe('Minimum seconds between returned FIT samples; does not average records.'),
          maxSamples: z.number().int().min(1).max(2000).default(1000),
          startSeconds: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0)
            .describe('Return samples at or after this elapsed time, for pagination.'),
          lapStartIndex: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0)
            .describe('Zero-based FIT lap offset; use nextLapStartIndex for the next independent lap page.'),
          maxLaps: z.number().int().min(1).max(100).default(100)
            .describe('Maximum native FIT laps per response; independent of sample time and sampling interval.'),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
      async ({ limit, dateRange, activityId, everySeconds, maxSamples, startSeconds, lapStartIndex, maxLaps }) => {
        try {
          if (activityId !== undefined && dateRange) return errorResult('Choose date discovery or one FIT activity ID.')
          const activities = activityId === undefined
            ? await getGarminActivities(limit,dateRange)
            : await getGarminActivityFit(activityId, everySeconds, maxSamples, startSeconds, lapStartIndex, maxLaps)
          const text = JSON.stringify(activities)
          if (Buffer.byteLength(text, 'utf8') > 512 * 1024) {
            return errorResult('Garmin response is too large. Reduce limit, maxSamples or maxLaps.')
          }
          return {
            content: [
              {
                type: 'text' as const,
                text,
              },
            ],
          }
        } catch {
          // Do not expose upstream responses, credentials, or health data in logs.
          return errorResult('Unable to retrieve Garmin data. The activity may be unavailable, the file invalid or too large, or Garmin temporarily unreachable.')
        }
      },
    )
  }

  const principal = options.trainingPrincipal
  if (process.env.STUNNA_ENABLED === 'true' && process.env.GARMIN_MCP_ENABLED === 'true' && principal?.healthScopes?.includes('garmin.read')) {
    if (principal.scopes.includes('training.read')) server.registerTool('get_cardio_performance', {
      title: 'Read cardiovascular performance',
      description: 'Stunna cardio metrics by sport and period. Request detail for a returned session with hydrate=true to retrieve full FIT windows. Never infer maximality, missing values or combine different setups. Predictions retain original anchor dates.',
      inputSchema: cardioFields.shape,
      _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['training.read', 'garmin.read'] }] },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    }, async input => {
      try {
        const {rows,...result}=await readCardio(principal,input)
        const response=input.detail?{version:result.version,detail:rows.find(r=>r.id===input.detail)}:result
        const text=JSON.stringify(response)
        if(Buffer.byteLength(text)>128*1024)return errorResult('Select a shorter cardio period or individual detail.')
        return {structuredContent:response,content:[{type:'text' as const,text}]}
      }catch{return errorResult('Cardio report unavailable. Check period, access and session.')}
    })
    if (principal.scopes.includes('training.read')) server.registerTool('get_cardio_coverage', {
      title: 'Check Stunna cardiovascular evidence',
      description: 'Read an inclusive maximum of 31 days of athlete-owned cardiovascular evidence. Optionally request native detail for one returned session ID. Check providerIssue, exclusions and completeness before comparison. Never count candidates or imported facts as separate workouts without resolving identity. Windows are observed capacity only, not proof of maximal effort.',
      inputSchema: inventoryFields.shape,
      _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['training.read', 'garmin.read'] }] },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    }, async input => {
      try {
        const result = await inventory(principal, input)
        const text = JSON.stringify(result)
        if (Buffer.byteLength(text, 'utf8') > 128 * 1024)
          return errorResult('Coverage response too large. Narrow the dates.')
        return { structuredContent: result, content: [{ type: 'text' as const, text }] }
      } catch { return errorResult('Coverage unavailable. Check access and select at most 31 days.') }
    })
    if (principal.scopes.includes('training.read')) server.registerTool('get_workout_garmin_candidates', {
      title:'Find Garmin activity for a completed workout',
      description:'Read up to eight recent candidate IDs for an athlete-owned completed pinned workout. All matches require explicit owner selection/confirmation; dates and modalities are hints. No background polling.',
      inputSchema:{sessionId:z.uuid()},
      annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true},
    },async ({sessionId})=>{
      try {
        const result=await trainingService().sources.candidates(principal,sessionId)
        return {structuredContent:result,content:[{type:'text' as const,text:JSON.stringify(result)}]}
      } catch {return errorResult('Garmin candidates unavailable or access denied.')}
    })
    if (principal.scopes.includes('training.read') && principal.scopes.includes('training.write')) server.registerTool('confirm_workout_garmin_activity', {
      title:'Confirm Garmin evidence for a completed workout',
      description:'Only after the owner explicitly selects/confirms this exact candidate activity ID for this completed session. Fetch and store bounded native FIT evidence; no client-supplied metrics. Requires Garmin read plus training read/write, exact revisions, reason and stable idempotency key. Use the selected candidate’s evidenceRevision. To add a second recording, obtain explicit owner confirmation of both activity IDs and pass pairAnchor.evidenceId as pairedWithEvidenceId. Changed evidence appends history. Identical evidence returns its existing revision. Never infer missing measurements or claim confirmation without owner consent.',
      inputSchema:sourceLinkInput.shape,
      annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:true},
    },async input=>{
      try {
        const result=await trainingService().sources.link(principal,input)
        return {structuredContent:result,content:[{type:'text' as const,text:JSON.stringify(result)}]}
      } catch(e) {
        if(e instanceof ApiError && e.status===409) return {...errorResult('Activity, revision or idempotency conflict. Re-read saved results before retrying.'),structuredContent:{errorCode:'REVISION_CONFLICT'}}
        return errorResult('Garmin evidence rejected or unavailable. Check explicit confirmation, permissions and saved session.')
      }
    })
  }
  if (process.env.STUNNA_ENABLED === 'true' && principal) {
    const actuals = options.actualsAdapter ?? createMcpTrainingActuals()
    server.registerTool('get_saved_workout_results', {
      title: 'Read saved workout actuals and history',
      description: 'Read bounded saved workout results by actual session UUID or planned workout UUID from the training calendar, optionally including chronological corrections and notes. sessionRpe is the saved overall workout effort, null when unrecorded. Use prescriptionRevision and exercisePrescriptions for the pinned exercise occurrence ID, one-based position and fixed dose. supersetPositions on the first member identifies the ordered positions in this pinned session. Keep results separate by occurrence. A null mapping means unknown. sets stays prescribed. Where adjustedSets is present, loggedOrdinals lists performed rows. Unlogged rows up to adjustedSets are pending, higher prescribed rows were omitted, and rows beyond sets are extra. set_count entries are adjustments only. For effective set corrections page reviewedSets separately by passing numeric nextReviewOffset (including zero) as reviewOffset with entry offset 0 until exhausted. Use limit 1 for large pages. Keep original entries and nextOffset separate. If nextPrescriptionOffset is returned, pass it as prescriptionOffset; reduce the entry limit if no mapping fits. Compare variable strength targets from workingSetPrescriptions to saved actuals by occurrenceId and set ordinal. Supply one workout identifier. Paired recordings share one reconciled summary. For a large pair, request sourceEvidenceId from either saved evidence entry to inspect its lap and sensor detail.',
      inputSchema: actualsPage.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['training.read'] }] },
    }, async input => {
      const trainingRead = principal.scopes.includes('training.read')
      if (input.sessionId === '00000000-0000-4000-8000-000000000001' && input.plannedSessionId === undefined) {
        // Reuse the existing diagnostic opt-in for this synthetic request only.
        const remainingMs = Date.parse(process.env.STUNNA_MCP_DISCOVERY_DIAGNOSTIC_UNTIL ?? '') - Date.now()
        if (remainingMs > 0 && remainingMs <= 15 * 60_000) {
          console.info('Stunna saved workout read diagnostic', { trainingRead, lookupReached: trainingRead })
        }
      }
      if (!trainingRead) {
        const metadataUrl = mcpResourceMetadataUrl()
        const error = errorResult('Authorize Stunna workout history access to continue.')
        if (!metadataUrl) return error
        return {
          ...error,
          _meta: {
            'mcp/www_authenticate': [
              `Bearer resource_metadata="${metadataUrl}", error="insufficient_scope", error_description="Authorize Stunna workout history access", scope="training.read"`,
            ],
          },
        }
      }
      try {
        const result = await actuals.read(principal, input)
        const data = JSON.stringify(result)
        if (Buffer.byteLength(data, 'utf8') > 128 * 1024) return errorResult('Response too large; reduce page size.')
        return { structuredContent: result, content: [{ type: 'text' as const, text: data }] }
      } catch { return errorResult('Saved workout results unavailable or access denied.') }
    })
    if (principal.scopes.includes('training.read') && principal.scopes.includes('training.write')) {
      server.registerTool('record_body_measurement', {
        title:'Record an owner-confirmed weight or waist measurement',
        description:'Use this write and verify its readback for each new coaching check-in. Only after explicit owner confirmation of the exact measured value, unit, time and time zone. Reuse the same idempotency key and payload on retry. Returns the saved measurement from storage.',
        inputSchema:confirmedMeasurement.shape,
        annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
      },async input => {
        try {
          const saved=await actuals.recordMeasurement(principal,input)
          return {structuredContent:{...saved,measured_at:new Date(saved.measured_at).toISOString()},content:[{type:'text' as const,text:JSON.stringify(saved)}]}
        } catch {return errorResult('Measurement or readback unconfirmed. Verify approval, scopes and values. Retry the original request and key after an uncertain response.')}
      })
    }
    if (principal.scopes.includes('training.write')) {
      const publisher = options.publishingAdapter ?? createMcpTrainingPublisher()
      server.registerTool('save_strategic_block',{
        title:'Record an owner-approved strategic block decision',
        description:'Read strategicBlocks in get_training_context first. Show the complete proposed decision and obtain explicit owner approval. Open with revision zero; after a close use predecessorId to transition. Revise the full plan or dates, assess without closing, or close with final AAR and actual end date. Pending ideas are unapproved. Separately approve weekly plans with strategicBlockId and detailed JIT prescriptions.',
        inputSchema:strategyFields.shape,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
      },async input=>{
        try {
          const result=await publisher.strategy(principal,input)
          return {structuredContent:result,content:[{type:'text' as const,text:JSON.stringify(result)}]}
        } catch {return errorResult('Strategic decision unconfirmed. Check approval, dates and current revision; reuse the original key for retries.')}
      })
      server.registerTool('save_weekly_training_intent', {
        title: 'Save approved high-level training week',
        description: 'Use Sunday–Saturday for new intents and reviewed weeks; Monday starts are legacy-compatible. Inspect existing calendar events and planned-session details first. Reuse and omit already-covered events, including a prior block’s Sunday placeholder. Stop for owner decision on conflicts. Skip the write if nothing remains. Read back saved plans and handoff after saving. After the owner approves the high-level weekly focus and intended workout dates/types, save one date-only non-executable placeholder per independently intended workout, including separate events on the same date. Plan dedicated mobility, yoga and stretching as separate kind=mobility sessions, even on lifting or cardio days. Exclude their minutes from the main workout. Give each session its own title, objective, rationale and duration. Read back distinct plan IDs for the same date and verify the kinds. Use the approved Block X · Week Y title when known. Include each approved days[].overview with its recurring workout title, concise objective, intensity and rationale when available. Supply expectedDurationMinutes only if explicitly planned. Do not invent times or detailed exercises for the week. Show the complete intent and optional methodology.coachingHandoff together and save only after the owner approves that exact proposal. Separate observations, assessment, approved next-exposure decisions, pending ideas and evidence gaps. Pending ideas do not authorize workout publication.',
        inputSchema: weeklyIntentFields.shape,
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      }, async input => {
        try {
          const result = await publisher.week(principal, input)
          return { structuredContent: result, content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
        } catch (error) {
          if (error instanceof ApiError && error.status === 409)
            return { ...errorResult('Weekly intent conflict. Re-read before retrying.'), structuredContent: { errorCode: 'REVISION_CONFLICT' } }
          return errorResult('Weekly intent rejected. Check scope, dates and ownership.')
        }
      })
      server.registerTool('cancel_planned_session', {
        description:'Only after explicit owner confirmation for this exact unstarted plan. Read current training context first. Use prescription revision 0 for unpublished intent. Never infer cancellation. Re-read after cancellation or conflict.',
        inputSchema:cancellationFields.shape,
        annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:false},
      },async input=>{
        try {
          const result=await publisher.cancel(principal,input)
          return {structuredContent:result,content:[{type:'text' as const,text:JSON.stringify(result)}]}
        } catch { return errorResult('Cancellation failed. Re-read the plan before retrying.') }
      })
      server.registerTool('publish_approved_workout', {
        title: 'Publish an explicitly owner-approved detailed workout',
        description: 'For dedicated timed mobility, use sideSeconds for each side and durationSeconds for both sides combined per round. Use sets for rounds. ONLY call AFTER showing the owner the COMPLETE proposed ordered detailed prescription (exercises, intervals, units, targets, rest, RPE, adjustments) and receiving explicit approval of THAT exact proposal in this conversation. Never auto-publish a suggestion. Use bench-press for flat barbell bench. Use distinct keys for mechanical variations, explicit equipment, loadBasis and stable variant for unilateral or travel setups, and performanceContext for events and recovery. Use one stable exercise key, one accordion and one Exercise Notes field for a contiguous movement and variation. For an explicitly approved superset, show the grouping for approval and supply supersetPositions only on its first exercise, listing all consecutive one-based positions in this workout in order (e.g. [2,3]). Use distinct movements within the group. Keep each exercise and its own sets, cues, rest and notes separate. Alternate by ordinal in one shared accordion, skipping exhausted members. Never infer grouping or reference another session. Read back the saved exercises and verify supersetPositions against the confirmed groups before reporting success. For variable doses supply one workingSets row per ordinal, with all reps or rep ranges, loads, RPE, duration and rest on the rows. Omitted row targets are unspecified. Keep sets and common loadBasis on the exercise. Never split solely by dose. Publish each standalone event against its own planned session. Use the separate mobility plan ID for dedicated mobility, yoga or stretching. Keep these out of the main exercise list, duration and completion requirements. Check existing sessions first and clarify ambiguous intent. Put logistics, equipment setup, signal acquisition and technique guidance in exercise notes. Structure only executable work, including physical transitions and timed recovery. If a dedicated mobility slot is missing, resolve it through approved weekly planning before publishing that block. Never append it to the main title, objective, rationale or exercises. Read back both plans after publication and check IDs, movements and durations. Never rely on free text alone. Keep integral warm-ups, cooldowns and accessories in the parent prescription, and preserve the intent of multisport events. Include the approval note, source provenance, reason, expected current revision and stable idempotency key. Server audit records the caller assertion; it cannot independently prove conversational consent. Re-read the latest approved revision on conflict.',
        inputSchema: approvedWorkoutFields.shape,
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      }, async input => {
        try {
          const result = await publisher.publish(principal, input)
          return { structuredContent: result, content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
        } catch (error) {
          if (error instanceof ApiError && error.status === 400 && error.message === mobilityGuidance)
            return errorResult(mobilityGuidance)
          if (error instanceof ApiError && error.status === 409)
            return { ...errorResult('Prescription revision or idempotency conflict. Re-read before retrying.'), structuredContent: { errorCode: 'REVISION_CONFLICT' } }
          if (error instanceof ApiError && error.status === 400 && error.message === supersetGuidance)
            return errorResult(supersetGuidance)
          return errorResult('Approved workout publication rejected. Check scope, plan and validated prescription.')
        }
      })
    }
    if (principal.scopes.includes('training.write')) server.registerTool('correct_saved_strength_result', {
      title: 'Save or correct strength results and notes',
      description: 'Write one validated strength set or exercise/workout note for an owned in-progress session. Record only actual set effort. Specify rpeScale lifting-rpe-rir only when confirmed or use actual rir. Never copy final-set, session or prescribed effort across sets. Requires exact revisions and a stable idempotency key; conflicting edits must be re-read.',
      inputSchema: actualsWrite.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async input => {
      try {
        const result = await actuals.write(principal, input)
        return { structuredContent: result, content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          return { ...errorResult('Workout revision or idempotency conflict. Re-read current results before retrying.'), structuredContent: { errorCode: 'REVISION_CONFLICT' } }
        }
        return errorResult('Workout write rejected. Check access and session state before retrying.')
      }
    })
  }
  if (process.env.STUNNA_ENABLED === 'true' && principal?.scopes.includes('training.read')) {
    const historyReader = options.historyReader ?? createTrainingHistoryReader()
    server.registerTool('get_training_history', {
      title: 'Search saved Stunna training history',
      description: 'Search athlete-owned workout, exercise benchmark, weight/waist, and training-block history by date/range, exercise or metric, and category. Returns bounded chronological records with provenance and saved-session IDs for detailed reads. Use exerciseKey for latest logged sets and benchmarks across confirmed aliases (bench-press includes barbell-bench-press). Set exactKey=true for original keys. Use historicalStatus, eventCorrection and reviewedSets where present. Match a reviewed set by occurrenceId and ordinal, replacing its logged value or adding an extra once. Preserve the immutable original receipt. Respect status, original units, scope and actual-v1 precision. Never propagate effort across sets. Preserve load basis, units and comparison context. Legacy narrative evidence is searchable with query but cannot establish individual sets. No known workout ID required. Workout details.rpe is the saved session-level effort. The workouts filter also includes benchmarks; use category=workout on returned records when counting sessions. standardized_noon denotes a date anchor. stored means observed time precision is unknown, including for measurements without import metadata.',
      inputSchema: historyFields.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['training.read'] }] },
    }, async input => {
      try {
        const result = await historyReader(principal, input)
        const text = JSON.stringify(result)
        if (Buffer.byteLength(text, 'utf8') > 128 * 1024)
          return errorResult('History response too large; narrow dates or page size.')
        return { structuredContent: result, content: [{ type: 'text' as const, text }] }
      } catch {
        return errorResult('Training history unavailable or access denied.')
      }
    })
    server.registerTool('get_training_context', {
      title: 'Get training context',
      description: 'Read the saved approved training prescription and Sunday–Saturday calendar for a date. Defaults to today in the athlete’s training time zone. weeklyHandoffs contains active approved coaching handoffs even on rest days; an empty list means none available for that date. Search block history for earlier weeks. Missing targets or previous performance remain null.',
      inputSchema: { date: contextDate.optional().describe('Training date in YYYY-MM-DD format') },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async input => {
      try {
        const context = await getTrainingContext(principal, input)
        return { structuredContent: context, content: [{ type: 'text' as const, text: JSON.stringify(context) }] }
      } catch {
        return errorResult('The saved training plan could not be loaded.')
      }
    })
  }

  return server
}
