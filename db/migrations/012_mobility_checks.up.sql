-- Source only. Preserve the existing append-only exercise identity and RLS.
ALTER TABLE stunna.session_entries DROP CONSTRAINT session_entries_kind_check;
ALTER TABLE stunna.session_entries ADD CONSTRAINT session_entries_kind_check
  CHECK (kind IN ('strength_set','interval','exercise_note','workout_note','execution_check','set_count','mobility_check'));

CREATE FUNCTION stunna.check_mobility_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE movement jsonb; bout_count integer;
BEGIN
  SELECT a.prescription_snapshot->'exercises'->((o->>'exercise')::integer) INTO movement
    FROM stunna.actual_sessions a, jsonb_array_elements(a.prescription_snapshot->'occurrences') o
    WHERE a.athlete_id=NEW.athlete_id AND a.id=NEW.session_id AND a.status='in_progress'
      AND a.prescription_snapshot->>'kind'='mobility' AND o->>'type'='exercise'
      AND o->>'id'=NEW.occurrence_id::text;
  bout_count := coalesce((movement->>'sets')::integer,1);
  IF movement IS NULL OR jsonb_typeof(NEW.value->'checks') IS DISTINCT FROM 'array'
     OR NEW.value - 'checks' <> '{}'::jsonb
     OR jsonb_array_length(NEW.value->'checks') NOT IN (bout_count,2*bout_count)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.value->'checks') v WHERE jsonb_typeof(v)<>'boolean') THEN
    RAISE EXCEPTION 'Invalid mobility check' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER session_entry_mobility BEFORE INSERT ON stunna.session_entries
  FOR EACH ROW WHEN (NEW.kind='mobility_check') EXECUTE FUNCTION stunna.check_mobility_entry();
