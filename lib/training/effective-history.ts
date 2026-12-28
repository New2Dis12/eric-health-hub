// All aliases below are static query fragments. Apply before paging/date filtering.
export const currentBenchmark = `NOT EXISTS (
 SELECT 1 FROM stunna.exercise_benchmarks correction
 WHERE correction.athlete_id=b.athlete_id AND correction.performance->>'version'='actual-v1'
 AND correction.performance->>'supersedes'=b.id::text)`
// The immutable completion receipt stays intact. Reviewed historical dispositions
// affect history and analytics, never reopen the workout player.
export const historicalStatus = `COALESCE((SELECT split_part(h.operation,':',2)
 FROM stunna.audit_events h WHERE h.athlete_id=a.athlete_id AND h.entity_id=a.id
 AND h.entity_type='historical_status'
 AND (a.status='completed' AND NOT EXISTS (
 SELECT 1 FROM stunna.write_requests w WHERE w.athlete_id=h.athlete_id AND w.idempotency_key=h.id AND w.result#>>'{review,receipt}'='in_progress')
 OR a.status='in_progress' AND EXISTS (
 SELECT 1 FROM stunna.write_requests w WHERE w.athlete_id=h.athlete_id AND w.idempotency_key=h.id
 AND w.result#>>'{review,receipt}'='in_progress' AND w.result#>>'{review,sessionRevision}'=a.revision::text))
 ORDER BY h.after_revision DESC LIMIT 1),a.status)`

// Correction receipts link a replacement to its predecessor without mutating
// either measurement. Direct ID readback remains available for audit/replay.
export const currentMeasurement = `NOT EXISTS (
 SELECT 1 FROM stunna.audit_events h WHERE h.athlete_id=m.athlete_id
 AND h.entity_id=m.id AND h.entity_type='measurement_superseded')`

// Append-only, owner-scoped review receipts. The audit ID is the request ID.
// Resolve revisions before filtering/paging, including reversals.
export const eventJoin = `LEFT JOIN LATERAL (
 SELECT w.result->'review' AS event FROM stunna.audit_events h
 JOIN stunna.write_requests w ON w.athlete_id=h.athlete_id AND w.idempotency_key=h.id
 WHERE h.athlete_id=a.athlete_id AND h.entity_id=a.id AND h.entity_type='historical_event'
 ORDER BY h.after_revision DESC LIMIT 1) correction ON true`
export const performed = `COALESCE((correction.event->>'at')::timestamptz,a.started_at)`
export const modality = `COALESCE(correction.event->>'modality',p.kind)`
export const measurementReview = `(SELECT w.result->'review' FROM stunna.audit_events h
 JOIN stunna.write_requests w ON w.athlete_id=h.athlete_id AND w.idempotency_key=h.id
 WHERE h.athlete_id=m.athlete_id AND h.entity_id=m.id AND h.entity_type='measurement_source' LIMIT 1)`
export const reviewedSets = `SELECT DISTINCT ON (h.entity_id,h.entity_type)
 h.entity_id AS session_id,h.id,h.after_revision,h.occurred_at,w.result->'review' AS patch
 FROM stunna.audit_events h JOIN stunna.write_requests w
 ON w.athlete_id=h.athlete_id AND w.idempotency_key=h.id
 WHERE h.athlete_id=$1 AND h.entity_type LIKE 'review-set:%'
 ORDER BY h.entity_id,h.entity_type,h.after_revision DESC`

// A measurement correction has a new ID and can never inherit the old point.
export const normalizedMeasurement = `(SELECT w.result->'normalized' FROM stunna.write_requests w
 WHERE w.athlete_id=m.athlete_id AND w.result->>'measurementId'=m.id::text AND w.result ? 'normalized' LIMIT 1)`

// Only reporting uses the prescription's calendar day. Keep performed for
// source matching and chronology. Imported plans represent historical evidence.
export function reportingDay(zone: '$3' | '$4' | '$5', plan: 'p' | 'plan' = 'p') {
  return `COALESCE(
    ((correction.event->>'at')::timestamptz AT TIME ZONE ${zone})::date,
    CASE WHEN ${plan}.source <> 'reviewed_import' THEN
      COALESCE(${plan}.planned_on,(${plan}.scheduled_at AT TIME ZONE ${plan}.time_zone)::date)
    END,
    (a.started_at AT TIME ZONE ${zone})::date)`
}

// Supplemental labels for manually logged recovery. Actual timestamps, effort,
// and notes stay on the owner-scoped session. Never infer recovery from text.
export const recoveryReceipt = `(SELECT w.result->'recovery' FROM stunna.write_requests w
  WHERE w.athlete_id=a.athlete_id AND w.result ? 'recovery'
    AND w.result->>'actualSessionId'=a.id::text LIMIT 1)`
export type RecoveryReceipt = { title:string; minutes:number; linked:boolean }
