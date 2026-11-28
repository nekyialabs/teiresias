-- Takes back 0018_cue_hint_shown.sql. The table is the log of the hints the cue showed, and the mind's own looks at them once those are
-- recorded: a feedback record that cannot be made again from anything else, so this refuses while any row is there rather than lose it.
-- To take the change back anyway, empty the table on purpose first (DELETE FROM cue_hint_shown;) and run this again.
-- Run it with the program put back to the version without the name hint: the version that has it writes this table on every hint while a
-- mind's cue mode is "hint" (a missing table is logged by class on each hint; the cue itself still answers). Safe to run twice.
DO $$
DECLARE
  held boolean := false;
BEGIN
  -- Dynamic, so the second run (the table already gone) plans nothing against a missing table.
  IF to_regclass('cue_hint_shown') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM cue_hint_shown)' INTO held;
  END IF;
  IF held THEN
    RAISE EXCEPTION 'cue_hint_shown holds the log of the hints shown; refusing to drop it. Empty the table on purpose (DELETE FROM cue_hint_shown) and run this again.';
  END IF;
END
$$;
DROP TABLE IF EXISTS cue_hint_shown;
DELETE FROM schema_migrations WHERE version = '0018';
