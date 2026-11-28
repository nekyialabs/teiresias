-- Takes back 0011_memory_entities.sql. The table holds the links a mind wrote itself (this journal is about Casey): they are the mind's
-- own words about its own memories and cannot be made again from anything else, so this refuses while any row is there rather than
-- lose them. To take the change back anyway, empty the table on purpose first (DELETE FROM memory_entities;) and run this again.
-- Run it with the program put back to the version without memory_entities: the version that has it reads this table on every look
-- and writes it on every write that names what it is about. Safe to run twice.
DO $$
DECLARE
  held boolean := false;
BEGIN
  -- Dynamic, so the second run (the table already gone) plans nothing against a missing table.
  IF to_regclass('memory_entities') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM memory_entities)' INTO held;
  END IF;
  IF held THEN
    RAISE EXCEPTION 'memory_entities holds links the mind wrote; refusing to drop them. Empty the table on purpose (DELETE FROM memory_entities) and run this again.';
  END IF;
END
$$;
DROP TRIGGER IF EXISTS observations_forget_entities ON observations;
DROP TRIGGER IF EXISTS journals_forget_entities ON journals;
DROP TRIGGER IF EXISTS events_forget_entities ON events;
DROP TRIGGER IF EXISTS lessons_forget_entities ON lessons;
DROP TRIGGER IF EXISTS predictions_forget_entities ON predictions;
DROP TRIGGER IF EXISTS inner_entries_forget_entities ON inner_entries;
DROP TRIGGER IF EXISTS threads_forget_entities ON threads;
DROP TRIGGER IF EXISTS tensions_forget_entities ON tensions;
DROP TRIGGER IF EXISTS identity_forget_entities ON identity;
DROP TRIGGER IF EXISTS compass_forget_entities ON compass;
DROP TRIGGER IF EXISTS images_forget_entities ON images;
DROP TRIGGER IF EXISTS relational_state_forget_entities ON relational_state;
DROP FUNCTION IF EXISTS memory_entities_forget();
DROP TABLE IF EXISTS memory_entities;
DELETE FROM schema_migrations WHERE version = '0011';
