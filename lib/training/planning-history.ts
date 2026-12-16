import 'server-only'
import type { Queryable } from './database'
import { eventJoin, historicalStatus, modality, performed } from './effective-history'
import type { Observation } from './planning'

// One bounded read for the selected day. The pinned revision identifies what
// was actually started. A corrected date alone cannot repair an elapsed clock.
export async function planningHistory(tx: Queryable, owner: string, date: string, zone: string) {
  const { rows } = await tx.query<Observation>(
    `
    SELECT a.id,a.started_at::text AS started,p.kind,b.title AS block,a.prescription_snapshot->>'title' AS title,
      extract(epoch FROM a.completed_at-a.started_at)::float8 AS seconds
    FROM stunna.actual_sessions a
    JOIN stunna.planned_sessions p ON p.athlete_id=a.athlete_id AND p.id=a.planned_session_id
    JOIN stunna.training_blocks b ON b.athlete_id=p.athlete_id AND b.id=p.block_id
    JOIN stunna.prescription_revisions r ON r.athlete_id=p.athlete_id AND r.planned_session_id=p.id
      AND r.revision=a.prescription_revision
    ${eventJoin}
    WHERE a.athlete_id=$1 AND r.source <> 'synthetic' AND a.status='completed'
      AND ${historicalStatus}='completed' AND ${modality}=p.kind AND ${performed}=a.started_at
      AND a.prescription_snapshot->>'kind'=p.kind AND a.prescription_snapshot->>'title' IS NOT NULL
      AND a.completed_at < ($2::date::timestamp AT TIME ZONE $3) AND a.completed_at <= transaction_timestamp()
      AND a.completed_at > a.started_at AND a.completed_at <= a.started_at + interval '24 hours'
      AND COALESCE(correction.event#>>'{cardio,phase}', (SELECT w.result#>>'{cardio,phase}'
        FROM stunna.write_requests w WHERE w.athlete_id=a.athlete_id
          AND w.result->>'actualSessionId'=a.id::text AND w.result ? 'completedAt' LIMIT 1),'') <> 'partial'
    ORDER BY a.started_at DESC,a.id LIMIT 512`,
    [owner, date, zone],
  )
  return rows
}
