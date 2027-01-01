-- Fail without deleting evidence if any mobility checks exist.
ALTER TABLE stunna.session_entries ADD CONSTRAINT pre_mobility_kinds
  CHECK (kind IN ('strength_set','interval','exercise_note','workout_note','execution_check','set_count'));
ALTER TABLE stunna.session_entries DROP CONSTRAINT session_entries_kind_check;
ALTER TABLE stunna.session_entries RENAME CONSTRAINT pre_mobility_kinds TO session_entries_kind_check;
DROP TRIGGER session_entry_mobility ON stunna.session_entries;
DROP FUNCTION stunna.check_mobility_entry();
