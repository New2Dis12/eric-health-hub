-- Source only. Apply separately before releasing the player. No grants or RLS changes.
ALTER TABLE stunna.session_entries DROP CONSTRAINT session_entries_kind_check;
ALTER TABLE stunna.session_entries ADD CONSTRAINT session_entries_kind_check
  CHECK (kind IN ('strength_set','interval','exercise_note','workout_note','execution_check','set_count'));
CREATE OR REPLACE FUNCTION stunna.check_entry_occurrence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE active_count integer; saved jsonb; saved_status text; occurrence jsonb; exercise jsonb; segment jsonb; metric jsonb;
BEGIN
  SELECT prescription_snapshot,status INTO saved,saved_status FROM stunna.actual_sessions
    WHERE athlete_id=NEW.athlete_id AND id=NEW.session_id;
  IF saved IS NULL OR saved_status IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION 'Pinned active session required' USING ERRCODE='23514';
  END IF;
  IF NEW.occurrence_id IS NOT NULL THEN
    SELECT o INTO occurrence FROM jsonb_array_elements(saved->'occurrences') o WHERE o->>'id'=NEW.occurrence_id::text;
    IF occurrence IS NULL OR (NEW.kind IN ('strength_set','exercise_note','set_count') AND occurrence->>'type'<>'exercise')
      OR (NEW.kind='interval' AND occurrence->>'type' NOT IN ('warmup','interval')) THEN
      RAISE EXCEPTION 'Invalid pinned occurrence' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.item_key <> NEW.kind || ':' || coalesce(NEW.occurrence_id::text,'session') || ':' || NEW.set_ordinal::text THEN
    RAISE EXCEPTION 'Invalid entry identity' USING ERRCODE='23514';
  END IF;
  exercise := saved->'exercises'->((occurrence->>'exercise')::integer);
  IF NEW.kind IN ('set_count','strength_set') THEN
    SELECT coalesce((SELECT (value->>'count')::integer FROM stunna.session_entries
      WHERE athlete_id=NEW.athlete_id AND session_id=NEW.session_id
        AND occurrence_id=NEW.occurrence_id AND kind='set_count'
      ORDER BY revision DESC LIMIT 1), (exercise->>'sets')::integer) INTO active_count;
  END IF;
  IF NEW.kind='set_count' THEN
    IF active_count IS NULL OR jsonb_typeof(NEW.value->'count') IS DISTINCT FROM 'number'
       OR NEW.value - 'count' <> '{}'::jsonb OR (NEW.value->>'count') !~ '^([1-9]|[1-4][0-9]|50)$'
       OR abs((NEW.value->>'count')::integer-active_count) <> 1
       OR EXISTS (SELECT 1 FROM stunna.session_entries
         WHERE athlete_id=NEW.athlete_id AND session_id=NEW.session_id AND occurrence_id=NEW.occurrence_id
           AND kind='strength_set' AND set_ordinal > (NEW.value->>'count')::integer) THEN
      RAISE EXCEPTION 'Invalid working set adjustment' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.kind='strength_set' THEN
    IF (exercise->>'sets') IS NULL OR NEW.set_ordinal > active_count OR
      NOT (NEW.value ?& ARRAY['reps','load','rpe','source']) OR
      NEW.value->>'source' IS DISTINCT FROM 'user_reported' OR
      (NEW.value->>'reps' IS NOT NULL AND ((NEW.value->>'reps')::numeric NOT BETWEEN 0 AND 500 OR (NEW.value->>'reps')::numeric <> trunc((NEW.value->>'reps')::numeric))) OR
      (NEW.value->>'rpe' IS NOT NULL AND (NEW.value->>'rpe')::numeric NOT BETWEEN 0 AND 10) OR
      (NEW.value->'load'<>'null'::jsonb AND (jsonb_typeof(NEW.value->'load')<>'object' OR
        NOT ((NEW.value->'load') ?& ARRAY['value','unit','basis']) OR
        NEW.value->'load'->>'unit' NOT IN ('kg','lb') OR
        NEW.value->'load'->>'basis' NOT IN ('total','per_hand','added','bodyweight') OR
        (NEW.value->'load'->>'value')::numeric NOT BETWEEN 0 AND 2000)) THEN
      RAISE EXCEPTION 'Invalid actual set' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.kind='interval' THEN
    segment := CASE WHEN occurrence->>'type'='warmup' THEN exercise->'warmups'->((occurrence->>'segment')::integer)
      ELSE exercise->'intervalBlocks'->((occurrence->>'block')::integer)->'segments'->((occurrence->>'segment')::integer) END;
    IF segment IS NULL OR segment->>'modality' NOT IN ('run','row','bike','ski') OR
      NEW.value->>'source' IS DISTINCT FROM 'user_reported' OR
      NOT (NEW.value ?& ARRAY['metrics','rpe','source']) OR (NEW.value->>'rpe' IS NOT NULL AND (NEW.value->>'rpe')::numeric NOT BETWEEN 0 AND 10) OR jsonb_typeof(NEW.value->'metrics') IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.value->'metrics')>8 THEN
      RAISE EXCEPTION 'Invalid actual interval' USING ERRCODE='23514';
    END IF;
    IF (SELECT count(*) <> count(DISTINCT m->>'metric') FROM jsonb_array_elements(NEW.value->'metrics') m) THEN
      RAISE EXCEPTION 'Duplicate actual metric' USING ERRCODE='23514';
    END IF;
    FOR metric IN SELECT * FROM jsonb_array_elements(NEW.value->'metrics') LOOP
      IF NOT (metric ?& ARRAY['metric','unit','value']) OR
        NOT (CASE metric->>'metric'
          WHEN 'duration' THEN metric->>'unit'='s'
          WHEN 'distance' THEN metric->>'unit' IN ('m','km','mi')
          WHEN 'speed' THEN metric->>'unit' IN ('m/s','km/h','mph')
          WHEN 'pace' THEN metric->>'unit' IN ('sec/km','sec/mi') AND segment->>'modality' IN ('run','ski')
          WHEN 'power' THEN metric->>'unit'='W'
          WHEN 'rowing_split' THEN metric->>'unit'='sec/500m' AND segment->>'modality'='row'
          WHEN 'stroke_rate' THEN metric->>'unit'='spm' AND segment->>'modality'='row'
          WHEN 'cycling_cadence' THEN metric->>'unit'='rpm' AND segment->>'modality'='bike'
          ELSE false END) OR
        (metric->>'value' IS NOT NULL AND (metric->>'value')::numeric NOT BETWEEN 0 AND CASE metric->>'metric' WHEN 'duration' THEN 86400 WHEN 'distance' THEN 1000000 WHEN 'speed' THEN 200 WHEN 'pace' THEN 86400 WHEN 'power' THEN 5000 WHEN 'rowing_split' THEN 86400 ELSE 300 END) THEN
        RAISE EXCEPTION 'Invalid actual metric' USING ERRCODE='23514';
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
