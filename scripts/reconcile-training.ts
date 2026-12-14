import { nativeRun, reviewedRun } from '../lib/training/cardio/native-laps'
import { eventJoin, performed, modality, measurementReview } from '../lib/training/effective-history'
import { reviewedPower, nativePower } from '../lib/training/cardio/native-power'
import { normalizeActual } from '../lib/training/canonical'
import { strengthActual } from '../lib/training/logging-models'
import { isDeepStrictEqual } from 'node:util'
import { readSourceResult } from '../lib/training/source-evidence'
// Private coordinator library. Never register as an HTTP/MCP tool.
// Caller supplies the authorized transaction boundary, never credentials in a manifest.
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { assertTrainingAccess, type TrainingPrincipal } from '../lib/training/auth'
import type { TrainingDatabase, Queryable } from '../lib/training/database'
import { blockMethodology, contextDate, localTrainingDate } from '../lib/training/context-models'
import { cardioContext } from '../lib/training/cardio/context'
import { observation, reference, disposition } from '../lib/training/observation'
import { canonicalKey, matchingKeys } from '../lib/training/identity'
import { currentMeasurement, currentBenchmark, historicalStatus } from '../lib/training/effective-history'
import { measurementSchema } from '../lib/training/models'
import { createTrainingService } from '../lib/training/service'
import { createMcpTrainingActuals } from '../lib/training/mcp-actuals'
import { createTrainingHistoryReader, type TrainingHistoryItem } from '../lib/training/history'
import { strengthTrends, imperial } from '../lib/training/performance-trends'

const item = { id: z.uuid(), source: reference, reason: reference }
const revision = z.number().int().nonnegative()
const session = { ...item, sessionId: z.uuid(), sessionRevision: revision, expectedRevision: revision }
const instant = z.iso.datetime({ offset: true })
const dateOnly = z.strictObject({
  kind: z.enum(['weight', 'waist']),
  value: z.number().positive().max(2000),
  unit: z.enum(['kg', 'lb', 'in', 'cm']),
  date: contextDate,
})
const fact = z.discriminatedUnion('kind', [
  z.strictObject({
    ...session,
    kind: z.literal('event'),
    nativePower: nativePower.optional(),
    watchBounds: z
      .strictObject({ sha256: z.string().regex(/^[a-f0-9]{64}$/), firstUtc: instant, lastUtc: instant })
      .optional(),
    cardio: cardioContext.optional(),
    planId: z.uuid(),
    planRevision: revision,
    originalKind: reference,
    originalAt: instant,
    modality: z
      .enum(['strength', 'run', 'row', 'bike', 'swim', 'ski', 'mobility', 'other', 'mixed', 'event'])
      .optional(),
    date: contextDate.optional(),
    at: instant.optional(),
    reverse: z.literal(true).optional(),
  }),
  z.strictObject({
    ...session,
    kind: z.literal('set'),
    occurrenceId: z.uuid(),
    ordinal: z.number().int().positive().max(10000),
    entryId: z.uuid().nullable(),
    entryRevision: revision,
    original: strengthActual.nullable(),
    actual: strengthActual.nullable(),
  }),
  z.strictObject({
    ...item,
    kind: z.literal('observation'),
    date: contextDate,
    at: z.iso.datetime({ offset: true }).optional(),
    confirmed: z.boolean(),
    actual: observation,
    nativeRun: nativeRun.optional(),
    nativePower: nativePower.optional(),
    independentOf: z.array(z.uuid()).default([]),
  }),
  z.strictObject({
    ...item,
    kind: z.literal('measurement'),
    supersedes: z.uuid().optional(),
    ownerConfirmed: z.literal(true),
    measurement: z.union([measurementSchema, dateOnly]),
  }),
  z.strictObject({
    ...item,
    kind: z.literal('status'),
    sessionId: z.uuid(),
    sessionRevision: revision,
    expectedRevision: revision,
    status: z.union([disposition.exclude(['planned', 'withdrawn']), z.literal('in_progress')]),
  }),
  z.strictObject({
    ...item,
    kind: z.literal('week'),
    weekId: z.uuid(),
    strategyId: z.uuid(),
    strategyRevision: revision,
    expectedRevision: revision,
  }),
  z.strictObject({
    ...item,
    kind: z.literal('disposition'),
    domain: z.enum(['training', 'measurement', 'device', 'recovery', 'strategy']),
    outcome: z.enum(['duplicate', 'already-linked', 'unsupported', 'uncertain', 'not-observed', 'provider-owned']),
    reference: reference,
  }),
])
export const manifest = z.strictObject({
  cutover: contextDate,
  from: contextDate.optional(),
  expectedEligible: revision,
  inventory: z.array(reference).min(1),
  facts: z.array(fact).min(1),
})
type Fact = z.infer<typeof fact>
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
function check(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason)
}

async function noon(tx: Queryable, date: string) {
  const row = (await tx.query("SELECT ($1::date+time '12:00') AT TIME ZONE 'America/Chicago' AS t", [date]))
    .rows[0]
  return new Date(row.t).toISOString()
}
async function apply(
  tx: Queryable,
  db: TrainingDatabase,
  p: TrainingPrincipal,
  athlete: string,
  zone: string,
  f: Fact,
  cutover: string,
) {
  if (f.kind === 'disposition') return f.outcome
  const digest = hash(f)
  const prior = (
    await tx.query('SELECT request_hash FROM stunna.write_requests WHERE athlete_id=$1 AND idempotency_key=$2', [
      athlete,
      f.id,
    ])
  ).rows[0]
  if (prior) {
    check(prior.request_hash === digest, 'Source ID collision')
    return 'replay'
  }
  const used = await tx.query(
    `SELECT id FROM stunna.audit_events WHERE athlete_id=$1 AND operation IN
 ('reviewed_import','status:missed','status:completed','status:rest','status:skipped','status:incomplete','status:in_progress')
 AND split_part(reason,' · ',1)=$2`,
    [athlete, f.source],
  )
  check(!used.rows.length && !f.source.includes(' · '), 'Source reference collision or stale revision')
  let normalized: unknown
  let review: Record<string, unknown> | undefined
  let entity: string,
    id: string,
    next = 1,
    operation = 'reviewed_import'
  if (f.kind === 'event' || f.kind === 'set') {
    id = f.sessionId
    const row = (
      await tx.query(
        `SELECT a.*,correction.event AS previous_event,p.kind,p.revision AS plan_revision,${performed} AS effective_at FROM stunna.actual_sessions a
      JOIN stunna.planned_sessions p ON p.athlete_id=a.athlete_id AND p.id=a.planned_session_id ${eventJoin}
      WHERE a.athlete_id=$1 AND a.id=$2`,
        [athlete, id],
      )
    ).rows[0]
    check(
      row && row.revision === f.sessionRevision && row.status === 'completed',
      'Stale session or not completed',
    )
    entity = f.kind === 'event' ? 'historical_event' : 'review-set:' + f.occurrenceId + ':' + f.ordinal
    const previous = (
      await tx.query(
        'SELECT after_revision FROM stunna.audit_events WHERE athlete_id=$1 AND entity_id=$2 AND entity_type=$3 ORDER BY after_revision DESC LIMIT 1',
        [athlete, id, entity],
      )
    ).rows[0]
    check((previous?.after_revision ?? 0) === f.expectedRevision, 'Stale review')
    next = f.expectedRevision + 1
    review = { source: f.source, revision: next, sessionRevision: f.sessionRevision }
    if (f.kind === 'event') {
      check(
        row.planned_session_id === f.planId &&
          row.plan_revision === f.planRevision &&
          row.kind === f.originalKind &&
          new Date(row.started_at).getTime() === Date.parse(f.originalAt),
        'Wrong original event',
      )
      check(
        f.reverse
          ? previous && !f.modality && !f.date && !f.at && !f.cardio && !f.nativePower && !f.watchBounds
          : (f.modality || f.date || f.cardio || f.nativePower || f.watchBounds) && (!f.at || f.date),
        'Provide complete event correction or explicit reversal',
      )
      const priorEvent = f.reverse ? undefined : row.previous_event
      const effectiveKind = f.modality ?? priorEvent?.modality ?? row.kind
      if (f.cardio)
        check(
          f.cardio.sport === effectiveKind || (effectiveKind === 'other' && f.cardio.sport === 'row'),
          'Wrong cardio context',
        )
      const device = { ...priorEvent?.device }
      if (f.nativePower || f.watchBounds || f.cardio?.mainLaps) {
        const saved = (await readSourceResult(tx, athlete, id)).evidence.map((r) => r.evidence)
        const watch = saved.find((r) => r.recording?.origin === 'garmin_device')
        if (f.cardio?.mainLaps)
          check(
            watch &&
              watch.contentSha256 === f.cardio.mainLaps.sha256 &&
              f.cardio.mainLaps.indices.every((i) => i < watch.coverage.nativeLaps),
            'Stale lap evidence',
          )
        if (f.watchBounds) {
          const b = f.watchBounds
          check(
            watch && watch.contentSha256 === b.sha256 && Date.parse(b.firstUtc) < Date.parse(b.lastUtc),
            'Stale watch evidence',
          )
          device.bounds = b
        }
        if (f.nativePower) {
          const r = f.nativePower
          const machine = saved.find((s) => s.sourceId === String(r.id))
          check(
            effectiveKind === 'bike' &&
              machine?.modality === 'bike' &&
              machine.startUtc &&
              machine.contentSha256 === r.sha256 &&
              machine.coverage.records === r.samples.length &&
              machine.summary.find((x) => x.field === 'elapsedSeconds')?.value === r.elapsed &&
              machine.summary.find((x) => x.field === 'timerSeconds')?.value === r.timer,
            'Stale power evidence',
          )
          device.power = reviewedPower(r, machine.startUtc, [{ metric: 'duration', unit: 's', value: r.elapsed }])
        }
      }
      const at =
        f.at ?? (f.date ? await noon(tx, f.date) : (priorEvent?.at ?? new Date(row.started_at).toISOString()))
      const date = localTrainingDate(new Date(at), zone)
      check(date <= cutover && (!f.date || date === f.date), 'Invalid effective training date')
      review = {
        ...review,
        originalAt: f.originalAt,
        originalKind: f.originalKind,
        planId: f.planId,
        ...(Object.keys(device).length && { device }),
        ...(priorEvent?.at && { at: priorEvent.at, anchor: priorEvent.anchor }),
        ...(priorEvent?.modality && { modality: priorEvent.modality }),
        ...(priorEvent?.cardio?.sport === effectiveKind && { cardio: priorEvent.cardio }),
        ...(f.date && { at, anchor: f.at ? 'recorded' : 'chicago-noon' }),
        ...(f.modality && { modality: f.modality }),
        ...(f.cardio && { cardio: f.cardio }),
        reversed: !!f.reverse,
      }
    } else {
      check(localTrainingDate(new Date(row.effective_at), zone) <= cutover, 'Set after cutover')
      const snapshot = row.prescription_snapshot
      const occurrence = snapshot?.occurrences.find((o: { id: string }) => o.id === f.occurrenceId)
      check(
        occurrence?.type === 'exercise' && snapshot.exercises[occurrence.exercise]?.key === occurrence.key,
        'Unknown pinned exercise',
      )
      const original = (
        await tx.query(
          `SELECT id,revision,value FROM stunna.session_entries WHERE athlete_id=$1 AND session_id=$2
        AND kind='strength_set' AND occurrence_id=$3 AND set_ordinal=$4 ORDER BY revision DESC LIMIT 1`,
          [athlete, id, f.occurrenceId, f.ordinal],
        )
      ).rows[0]
      check(
        (original?.id ?? null) === f.entryId &&
          (original?.revision ?? 0) === f.entryRevision &&
          isDeepStrictEqual(original?.value ?? null, f.original),
        'Original set mismatch',
      )
      check(
        f.actual
          ? !!(f.actual.load || f.actual.reps != null || f.actual.rpe != null || f.actual.rir != null)
          : previous,
        'Missing actual or predecessor',
      )
      review = {
        ...review,
        ...(f.actual && {
          normalized: normalizeActual(occurrence.key, f.actual, snapshot.exercises[occurrence.exercise].equipment),
        }),
        occurrenceId: f.occurrenceId,
        ordinal: f.ordinal,
        entryId: f.entryId,
        entryRevision: f.entryRevision,
        original: f.original,
        ...(f.actual ? { actual: f.actual } : { reversed: true }),
      }
    }
  } else if (f.kind === 'observation') {
    const a = f.actual
    check(f.date <= cutover && Boolean(f.at) === (a.anchor === 'recorded'), 'Invalid event date or precision')
    const instant =
      f.at ??
      (await tx.query("SELECT ($1::date+time '12:00') AT TIME ZONE 'America/Chicago' AS t", [f.date])).rows[0].t
    check(localTrainingDate(new Date(instant), zone) === f.date, 'Anchor conflicts with athlete date')
    normalized = normalizeActual(
      a.originalKey,
      { ...(a.set ?? a.interval), source: 'user_reported' },
      a.equipment,
    )
    const native = f.nativePower ?? f.nativeRun
    if (native) {
      check(
        f.confirmed &&
          a.status === 'completed' &&
          a.precision === 'exact' &&
          a.interval &&
          a.context === 'training' &&
          f.at &&
          a.anchor === 'recorded' &&
          a.cardio &&
          !(f.nativePower && f.nativeRun),
        'Verified recording required',
      )
      const projection = normalizeActual(a.originalKey, { ...a.interval, source: 'user_reported' })
      check(projection?.kind === 'interval', 'Invalid interval')
      const source = 'garmin:' + native.id
      const duplicate = await tx.query(
        `SELECT b.id FROM stunna.exercise_benchmarks b JOIN stunna.write_requests w ON w.athlete_id=b.athlete_id AND w.idempotency_key=b.id
        WHERE b.athlete_id=$1 AND ${currentBenchmark} AND b.id IS DISTINCT FROM $2 AND
        (w.result#>>'{normalized,recording,source}'=$3 OR w.result#>>'{normalized,recording,sha256}'=$4)`,
        [athlete, a.supersedes ?? null, source, native.sha256],
      )
      check(!duplicate.rows.length, 'Recording already normalized')
      if (f.nativeRun) {
        const linked = await tx.query(
          `SELECT 1 FROM stunna.source_links l JOIN stunna.source_evidence_revisions e ON e.athlete_id=l.athlete_id AND e.link_id=l.id WHERE l.athlete_id=$1 AND (l.source_id=$2 OR e.evidence->>'contentSha256'=$3) LIMIT 1`,
          [athlete, String(native.id), native.sha256],
        )
        check(!linked.rows.length, 'Already linked recording')
        normalized = {
          ...projection,
          recording: reviewedRun(f.nativeRun, a.cardio, f.at, projection.values.seconds),
        }
      } else {
        check(
          f.nativePower && a.cardio.sport === 'bike' && a.cardio.phase === 'whole',
          'Verified whole ride required',
        )
        normalized = { ...projection, recording: reviewedPower(f.nativePower, f.at, a.interval.metrics) }
      }
    }
    const key = canonicalKey(a.originalKey)
    const ref = f.source + (f.at ? '' : ':noon')
    const { rows } = await tx.query(
      `SELECT b.id,b.performed_at,b.performance,b.exercise_key,b.source_reference FROM stunna.exercise_benchmarks b
    WHERE b.athlete_id=$1 AND ${currentBenchmark} AND
    (id=$2 OR source_reference=$3 OR (exercise_key=ANY($4::text[]) AND
      (performance->>'exposure'=$5 OR (performed_at AT TIME ZONE $6)::date=$7)))`,
      [athlete, a.supersedes ?? null, ref, matchingKeys(key), a.exposure, zone, f.date],
    )
    const old = rows.find((r) => r.id === a.supersedes)
    if (a.supersedes)
      check(
        old && canonicalKey(old.exercise_key) === key && (old.performance.revision ?? 1) + 1 === a.revision,
        'Unknown or stale predecessor',
      )
    for (const r of rows) {
      if (r === old) continue
      check(r.source_reference !== ref, 'Duplicate source fact')
      if (r.performance.version === 'actual-v1' && r.performance.exposure === a.exposure) {
        check(r.performance.ordinal !== a.ordinal, 'Duplicate exposure ordinal')
      } else check(f.independentOf.includes(r.id), 'Unresolved historical overlap')
    }
    const live = await tx.query(
      `SELECT id,${performed} AS effective_at FROM stunna.actual_sessions a ${eventJoin} WHERE athlete_id=$1 AND
     (${performed} AT TIME ZONE $2)::date=$3 AND EXISTS(SELECT 1 FROM jsonb_array_elements(a.prescription_snapshot->'exercises') e WHERE e->>'key'=ANY($4::text[]))`,
      [athlete, zone, f.date, matchingKeys(key)],
    )
    check(
      live.rows.every(
        (r) =>
          f.independentOf.includes(r.id) &&
          a.exposure !== r.id &&
          (!f.at || Date.parse(f.at) !== new Date(r.effective_at).getTime()),
      ),
      'Unresolved live overlap',
    )
    await tx.query(
      `INSERT INTO stunna.exercise_benchmarks(id,athlete_id,exercise_key,performed_at,performance,source,verification_status,comparison_context,source_reference)
    VALUES($1,$2,$3,$4,$5,'reviewed_import',$6,$7,$8)`,
      [
        f.id,
        athlete,
        a.originalKey,
        instant,
        JSON.stringify(a),
        f.confirmed ? 'verified' : 'unverified',
        a.variant ?? '',
        ref,
      ],
    )
    entity = 'exercise_benchmark'
    id = f.id
    next = a.revision
  } else if (f.kind === 'measurement') {
    const raw = f.measurement
    const m =
      'date' in raw
        ? measurementSchema.parse({
            kind: raw.kind,
            value: raw.value,
            unit: raw.unit,
            timeZone: 'America/Chicago',
            measuredAt: await noon(tx, raw.date),
          })
        : raw
    review = { source: f.source, anchor: 'date' in raw ? 'chicago-noon' : 'recorded' }
    check(localTrainingDate(new Date(m.measuredAt), m.timeZone) <= cutover, 'Future measurement')
    const existing = await tx.query(
      `SELECT m.id FROM stunna.body_measurements m WHERE athlete_id=$1 AND kind=$2 AND (measured_at=$3 OR m.id=$4) AND ${currentMeasurement}`,
      [athlete, m.kind, m.measuredAt, f.supersedes ?? null],
    )
    check(
      f.supersedes ? existing.rows.length === 1 && existing.rows[0].id === f.supersedes : !existing.rows.length,
      'Measurement collision or stale revision',
    )
    const saved = await createMcpTrainingActuals(() => createTrainingService(db)).recordMeasurement(p, {
      measurement: m,
      ownerConfirmed: true,
      reason: f.source,
      idempotencyKey: uuidForMeasurement(f.id),
    })
    check(
      saved?.kind === m.kind &&
        saved.unit === m.unit &&
        Number(saved.value) === m.value &&
        saved.time_zone === m.timeZone &&
        new Date(saved.measured_at).getTime() === Date.parse(m.measuredAt),
      'Measurement readback mismatch',
    )
    entity = 'measurement_source'
    id = saved.id
    if (f.supersedes)
      await tx.query(
        `INSERT INTO stunna.audit_events(id,athlete_id,actor_sub,operation,entity_type,entity_id,before_revision,after_revision,reason,source)
    VALUES($1,$2,$3,$4,'measurement_superseded',$5,1,2,$6,$7)`,
        [uuidForMeasurement(f.id), athlete, p.subject, 'replaced_by:' + id, f.supersedes, f.reason, p.source],
      )
  } else if (f.kind === 'status') {
    const result = await tx.query(
      `SELECT ${performed} AS started_at,a.revision,a.status,a.notes,a.rpe,
    EXISTS(SELECT 1 FROM stunna.session_entries e WHERE e.athlete_id=a.athlete_id AND e.session_id=a.id) AS logged,COALESCE((SELECT max(after_revision) FROM stunna.audit_events
    WHERE athlete_id=$1 AND entity_type='historical_status' AND entity_id=a.id),0) AS n
    FROM stunna.actual_sessions a ${eventJoin} WHERE athlete_id=$1 AND id=$2`,
      [athlete, f.sessionId],
    )
    const row = result.rows[0]
    check(
      row &&
        localTrainingDate(new Date(row.started_at), zone) <= cutover &&
        row.revision === f.sessionRevision &&
        row.n === f.expectedRevision &&
        (row.status === 'completed'
          ? f.status !== 'in_progress'
          : !row.logged &&
            !row.notes?.trim() &&
            row.rpe == null &&
            (f.status === 'missed' || f.status === 'skipped' || (f.status === 'in_progress' && row.n > 0))),
      'Stale or unfinished session',
    )
    review = { source: f.source, receipt: row.status, sessionRevision: f.sessionRevision }
    entity = 'historical_status'
    id = f.sessionId
    next = row.n + 1
    operation = 'status:' + f.status
  } else {
    const { rows } = await tx.query(
      `SELECT b.id,b.starts_on::text AS start,b.ends_on::text AS finish,r.context,r.revision
    FROM stunna.training_blocks b LEFT JOIN LATERAL (SELECT revision,context FROM stunna.block_context_revisions
    WHERE athlete_id=$1 AND block_id=b.id AND approved_at<=transaction_timestamp() ORDER BY revision DESC LIMIT 1) r ON true
    WHERE b.athlete_id=$1 AND b.id IN ($2,$3)`,
      [athlete, f.weekId, f.strategyId],
    )
    const week = rows.find((r) => r.id === f.weekId),
      block = rows.find((r) => r.id === f.strategyId)
    const plan = block?.context?.strategy
    check(
      week &&
        !week.context?.strategy &&
        plan &&
        block.revision === f.strategyRevision &&
        (week.revision ?? 0) === f.expectedRevision &&
        ((week.start >= plan.startsOn && week.finish <= plan.endsOn) ||
          (new Date(week.start + 'T00:00Z').getUTCDay() <= 1 &&
            Math.min(Date.parse(week.finish), Date.parse(plan.endsOn)) -
              Math.max(Date.parse(week.start), Date.parse(plan.startsOn)) >=
              5 * 86400000)) &&
        Date.parse(week.finish) - Date.parse(week.start) === 6 * 86400000,
      'Invalid week or strategy revision',
    )
    next = f.expectedRevision + 1
    entity = 'block_context_revision'
    id = f.weekId
    // A legacy week may have no authored methodology. Carry forward existing
    // content verbatim and validate the link against the Training reader contract.
    const linked = {
      ...(week.context ?? { weeklyStructure: [], progressionRules: [], sourceReferences: [] }),
      strategicBlockId: f.strategyId,
    }
    blockMethodology.safeExtend({ strategicBlockId: z.uuid() }).parse(linked)
    await tx.query(
      'INSERT INTO stunna.block_context_revisions(athlete_id,block_id,revision,context,change_reason) VALUES($1,$2,$3,$4,$5)',
      [athlete, id, next, JSON.stringify(linked), f.reason],
    )
  }
  await tx.query(
    `INSERT INTO stunna.audit_events(id,athlete_id,actor_sub,operation,entity_type,entity_id,before_revision,after_revision,reason,source)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      f.id,
      athlete,
      p.subject,
      operation,
      entity,
      id,
      next - 1 || null,
      next,
      f.source + ' · ' + f.reason,
      p.source,
    ],
  )
  await tx.query(
    'INSERT INTO stunna.write_requests(athlete_id,idempotency_key,request_hash,result) VALUES($1,$2,$3,$4)',
    [athlete, f.id, digest, JSON.stringify({ entity, id, next, review, normalized })],
  )
  return 'appended'
}

function uuidForMeasurement(id: string) {
  const h = hash(['measurement', id])
  return [h.slice(0, 8), h.slice(8, 12), '4' + h.slice(13, 16), '8' + h.slice(17, 20), h.slice(20, 32)].join('-')
}

async function coverage(
  tx: Queryable,
  db: TrainingDatabase,
  p: TrainingPrincipal,
  athlete: string,
  zone: string,
  cutover: string,
  from?: string,
) {
  const read = createTrainingHistoryReader(() => db, { includeIntervals: true })
  const keys = (
    await tx.query(
      `SELECT DISTINCT exercise_key AS key FROM stunna.exercise_benchmarks WHERE athlete_id=$1
 UNION SELECT e->>'key' FROM stunna.actual_sessions a CROSS JOIN LATERAL jsonb_array_elements(a.prescription_snapshot->'exercises') e
 WHERE a.athlete_id=$1 ORDER BY key`,
      [athlete],
    )
  ).rows.map((r) => String(r.key))
  const exercises = []
  let eligible = 0
  for (const key of new Set(keys.map(canonicalKey))) {
    const records: TrainingHistoryItem[] = []
    for (let offset = 0; ; offset += 50) {
      check(offset <= 10000, 'Reader limit reached; partition the reconciliation')
      const page = await read(p, { exerciseKey: key, toDate: cutover, offset, limit: 50 })
      records.push(...page.records)
      if (!page.hasMore) break
    }
    for (const t of strengthTrends(key, records, from)) {
      const count = t.metric === 'estimate' ? t.points.length : 0
      eligible += count
      exercises.push({
        key,
        variant: t.label,
        available: t.available,
        eligible: count,
        metric: t.metric,
        baseline: t.baseline ?? t.points[0],
        latest: t.points.at(-1),
        points: t.points,
        evidence: t.rows.map(({ source: r, note, description }) => ({
          id: r.id,
          date: r.date,
          source: r.source,
          reference: r.sourceReference,
          originalKey: r.details.exerciseKey ?? r.label,
          sessionId: r.details.sessionId,
          occurrenceId: r.details.occurrenceId,
          ordinal: r.details.setOrdinal,
          originalEntryId: r.details.originalEntryId,
          revision: r.details.revision,
          status: r.details.sessionStatus,
          precision: r.timePrecision,
          note,
          description,
          performance: r.details.performance,
          correction: r.details.setCorrection,
          event: r.details.eventCorrection,
          actual: r.category === 'benchmark' ? undefined : r.details.actual,
        })),
      })
    }
  }
  const sessions = (
    await tx.query(
      `SELECT a.id,a.started_at AS original_at,${performed} AS started_at,correction.event,a.revision,a.rpe,a.source,a.status AS receipt,${historicalStatus} AS status,
   a.prescription_revision,${modality} AS kind,p.kind AS original_kind,p.source AS plan_source FROM stunna.actual_sessions a JOIN stunna.planned_sessions p
   ON p.athlete_id=a.athlete_id AND p.id=a.planned_session_id ${eventJoin} WHERE a.athlete_id=$1 AND
   (${performed} AT TIME ZONE $2)::date BETWEEN coalesce($3::date,'-infinity') AND $4 ORDER BY ${performed},a.id`,
      [athlete, zone, from ?? null, cutover],
    )
  ).rows
  const measurements = (
    await tx.query(
      `SELECT id,kind,value,unit,source,time_zone,measured_at,${measurementReview} AS review,(measured_at AT TIME ZONE time_zone)::date::text AS day
   FROM stunna.body_measurements m WHERE athlete_id=$1 AND ${currentMeasurement} AND (measured_at AT TIME ZONE time_zone)::date<=$2 ORDER BY day,measured_at,id`,
      [athlete, cutover],
    )
  ).rows
  const body = ['weight', 'waist'].map((kind) => {
    const series = measurements
      .filter((r) => r.kind === kind)
      .map((r) => ({ ...r, day: String(r.day), imperial: imperial(Number(r.value), r.unit) }))
    const points = series.filter((r) => !from || r.day >= from)
    return { kind, baseline: from ? (series.filter((r) => r.day <= from).at(-1) ?? points[0]) : points[0], points }
  })
  const blocks = (
    await tx.query(
      `SELECT DISTINCT ON (block_id) block_id,revision,context->'strategy' AS strategy,
    context->>'strategicBlockId' AS parent FROM stunna.block_context_revisions WHERE athlete_id=$1 AND approved_at<=transaction_timestamp()
    ORDER BY block_id,revision DESC`,
      [athlete],
    )
  ).rows
  const plans = (
    await tx.query(
      `SELECT p.id,p.kind,p.block_id,p.planned_on,p.scheduled_at,a.id AS actual
  FROM stunna.planned_sessions p LEFT JOIN stunna.actual_sessions a ON a.planned_session_id=p.id AND a.athlete_id=p.athlete_id
  WHERE p.athlete_id=$1 AND coalesce(p.planned_on,(p.scheduled_at AT TIME ZONE p.time_zone)::date)
  BETWEEN coalesce($2::date,'-infinity') AND $3 ORDER BY p.id`,
      [athlete, from ?? null, cutover],
    )
  ).rows
  const devices = []
  if ((await tx.query("SELECT to_regclass('stunna.source_links') AS links")).rows[0].links) {
    const linked = (
      await tx.query(
        'SELECT DISTINCT session_id FROM stunna.source_links WHERE athlete_id=$1 ORDER BY session_id',
        [athlete],
      )
    ).rows
    for (const r of linked) {
      if (!sessions.some((s) => s.id === r.session_id)) continue
      const result = await readSourceResult(tx, athlete, r.session_id)
      devices.push({
        session: r.session_id,
        sources: result.evidence.map((s) => ({ id: s.id, source: s.evidence.sourceId, revision: s.revision })),
        summary: result.reconciled,
      })
    }
  }
  const counts: Record<string, number> = {}
  const references = new Map<string, string[]>()
  for (const series of exercises)
    for (const r of series.evidence) {
      const bucket = r.source === 'reviewed_import' ? 'imported' : 'live'
      counts[bucket] = (counts[bucket] ?? 0) + 1
      const status = String(r.status ?? 'legacy')
      counts[status] = (counts[status] ?? 0) + 1
      if (r.reference) references.set(r.reference, [...(references.get(r.reference) ?? []), r.id])
    }
  const sharedReferences = Array.from(references).filter(([, ids]) => ids.length > 1)
  return {
    cutover,
    from,
    keys,
    eligible,
    exercises,
    counts,
    sharedReferences,
    plans,
    sessions,
    completed: sessions.filter((s) => s.status === 'completed').length,
    body,
    blocks,
    devices,
  }
}

// Dry runs exercise the identical statements and readers, then always roll back.
// A digest binds execution to an independently approved normalized manifest and owner.
export async function reconcile(
  database: TrainingDatabase,
  p: TrainingPrincipal,
  input: unknown,
  approvedDigest?: string,
) {
  assertTrainingAccess(p, 'training.read')
  assertTrainingAccess(p, 'training.write')
  check(process.env.STUNNA_ENABLED === 'true', 'Training disabled')
  const m = manifest.parse(input)
  const digest = hash([p.subject, m])
  const sources = new Set(m.inventory)
  check(
    (!m.from || m.from <= m.cutover) &&
      sources.size === m.inventory.length &&
      sources.size === m.facts.length &&
      new Set(m.facts.map((f) => f.id)).size === m.facts.length &&
      m.facts.every((f) => sources.delete(f.source)),
    'Missing or duplicate source facts',
  )
  if (approvedDigest !== undefined) check(approvedDigest === digest, 'Manifest or owner changed')
  const rollback = new Error('dry run')
  async function run(tx: Queryable) {
    const db: TrainingDatabase = {
      transaction: async (subject, work) => {
        check(subject === p.subject, 'Owner mismatch')
        return work(tx)
      },
    }
    const a = (
      await tx.query('SELECT id,time_zone FROM stunna.athletes WHERE auth0_sub=$1 FOR UPDATE', [p.subject])
    ).rows[0]
    check(a, 'Missing athlete')
    const snapshot = () => coverage(tx, db, p, a.id, a.time_zone, m.cutover, m.from)
    const before = await snapshot()
    const results = []
    for (const f of m.facts) {
      const outcome = await apply(tx, db, p, a.id, a.time_zone, f, m.cutover)
      results.push({
        source: f.source,
        id: f.id,
        reason: f.reason,
        outcome,
        ...(f.kind === 'disposition' && { domain: f.domain, reference: f.reference }),
      })
    }
    // Validate final state so a single transaction can correct all rows of
    // a multi-set exposure without requiring inconsistent intermediate commits.
    const touched = m.facts.flatMap((f) => (f.kind === 'observation' ? [f.actual.exposure] : []))
    if (touched.length) {
      const { rows } = await tx.query(
        `SELECT performance->>'exposure' FROM stunna.exercise_benchmarks b
        WHERE athlete_id=$1 AND performance->>'version'='actual-v1' AND ${currentBenchmark}
        AND performance->>'exposure'=ANY($2::text[]) AND performance->>'status'<>'withdrawn'
        GROUP BY performance->>'exposure'
        HAVING count(DISTINCT performed_at)>1 OR count(DISTINCT performance->>'status')>1
        OR count(DISTINCT performance->>'sessionRpe')>1`,
        [a.id, touched],
      )
      check(!rows.length, 'Conflicting exposure date, completion or effort')
    }
    const after = await snapshot()
    const matches = after.eligible === m.expectedEligible
    if (approvedDigest) check(matches, 'Eligible count mismatch')
    return {
      digest,
      mode: approvedDigest ? 'apply' : 'dry-run',
      before,
      after,
      expected: m.expectedEligible,
      matches,
      results,
    }
  }
  let report: Awaited<ReturnType<typeof run>> | undefined
  try {
    return await database.transaction(p.subject, async (tx) => {
      report = await run(tx)
      if (!approvedDigest) throw rollback
      return report
    })
  } catch (error) {
    if (error === rollback && report) return report
    throw error
  }
}
