-- Takes back 0024_compass_thread_edges.sql: the thread_id and act columns on compass_provenance go, and source_id is required again.
--
-- An edge to a real thread is the mind's record of why it holds a value, and before 0024 there was nowhere to keep one (source_id
-- cannot hold a thread's id), so this refuses while any exists. To take the change back anyway, remove them on purpose and run this again:
--   DELETE FROM compass_provenance WHERE thread_id IS NOT NULL;
-- The act marks need no care: the reason still says refusal or hold. Run it by hand (psql), BEFORE starting a program older than 0024:
-- the migrator never reads down files (src/db/migrate.ts). Safe to run twice.
DO $$
BEGIN
  -- (Only while the column is there: on a second run it has gone, and the check has nothing to read.)
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'compass_provenance' AND column_name = 'thread_id') THEN
    IF EXISTS (SELECT 1 FROM compass_provenance WHERE thread_id IS NOT NULL) THEN
      RAISE EXCEPTION 'compass_provenance holds edges to threads (thread_id); refusing to drop the column. Remove them on purpose (see the top of this file) and run this again.';
    END IF;
  END IF;
END
$$;
DROP INDEX IF EXISTS compass_provenance_thread_idx;
ALTER TABLE compass_provenance DROP CONSTRAINT IF EXISTS compass_provenance_source_check;
ALTER TABLE compass_provenance DROP CONSTRAINT IF EXISTS compass_provenance_act_check;
ALTER TABLE compass_provenance ALTER COLUMN source_id SET NOT NULL;
ALTER TABLE compass_provenance DROP COLUMN IF EXISTS act;
ALTER TABLE compass_provenance DROP COLUMN IF EXISTS thread_id;
DELETE FROM schema_migrations WHERE version = '0024';
