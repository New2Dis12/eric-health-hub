-- Read-only candidate check for ONE privately reviewed source row.
-- Bind actual-session UUID, planned-session UUID, expected stored kind, and
-- independently verified source modality. The caller sets the normal RLS subject.
SELECT a.id AS session_id, p.id AS planned_session_id, p.kind AS stored_kind,
       $4::text AS proposed_kind, p.revision AS plan_revision,
       a.revision AS session_revision, p.source AS plan_source,
       a.source AS session_source, a.notes AS original_evidence
FROM stunna.actual_sessions a
JOIN stunna.planned_sessions p ON p.athlete_id=a.athlete_id AND p.id=a.planned_session_id
JOIN stunna.athletes owner ON owner.id=a.athlete_id
WHERE owner.auth0_sub=current_setting('stunna.subject',true)
  AND a.id=$1 AND p.id=$2 AND p.kind=$3 AND a.prescription_snapshot IS NULL
  AND (p.source='reviewed_import' OR
       (p.purpose ~* 'retrospective' AND a.notes ~* '(historical import|imported from|standardized (Chicago )?noon)'))
  AND $4::text IN ('strength','run','bike','swim','mobility','other')
  AND p.kind<>$4
