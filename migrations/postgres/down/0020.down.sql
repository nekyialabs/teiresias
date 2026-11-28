-- Takes back 0020_lesson_triggers.sql. lesson_triggers holds triggers the mind wrote for its own lessons, and lesson_trigger_fired the record of when
-- they held a call: neither can be made again from anything else, so this refuses while either has a row rather than lose it.
-- To take the change back anyway, empty them on purpose first (DELETE FROM lesson_trigger_fired; DELETE FROM lesson_triggers;) and run this again.
-- Run it with the program put back to the version without lesson triggers: the version that has them reads these tables whenever a mind has the
-- switch on (a missing table is a refused read, and the hook then lets every call through). Safe to run twice.
DO $$
DECLARE
  held boolean := false;
BEGIN
  -- Dynamic, so the second run (the tables already gone) plans nothing against a missing table.
  IF to_regclass('lesson_triggers') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM lesson_triggers)' INTO held;
  END IF;
  IF NOT held AND to_regclass('lesson_trigger_fired') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM lesson_trigger_fired)' INTO held;
  END IF;
  IF held THEN
    RAISE EXCEPTION 'lesson_triggers or lesson_trigger_fired holds rows; refusing to drop them. Empty them on purpose (DELETE FROM lesson_trigger_fired; DELETE FROM lesson_triggers) and run this again.';
  END IF;
END
$$;
DROP TABLE IF EXISTS lesson_trigger_fired;
DROP TABLE IF EXISTS lesson_triggers;
DELETE FROM schema_migrations WHERE version = '0020';
