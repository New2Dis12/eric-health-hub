// All aliases below are static query fragments. Apply before paging/date filtering.
export const currentBenchmark = `NOT EXISTS (
 SELECT 1 FROM stunna.exercise_benchmarks correction
 WHERE correction.athlete_id=b.athlete_id AND correction.performance->>'version'='actual-v1'
 AND correction.performance->>'supersedes'=b.id::text)`
// The immutable completion receipt stays intact. Reviewed historical dispositions
// affect history and analytics, never reopen the workout player.
export const historicalStatus = `COALESCE((SELECT split_part(h.operation,':',2)
 FROM stunna.audit_events h WHERE h.athlete_id=a.athlete_id AND h.entity_id=a.id
 AND h.entity_type='historical_status' ORDER BY h.after_revision DESC LIMIT 1),a.status)`

// Correction receipts link a replacement to its predecessor without mutating
// either measurement. Direct ID readback remains available for audit/replay.
export const currentMeasurement = `NOT EXISTS (
 SELECT 1 FROM stunna.audit_events h WHERE h.athlete_id=m.athlete_id
 AND h.entity_id=m.id AND h.entity_type='measurement_superseded')`
