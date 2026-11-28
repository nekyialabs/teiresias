-- Takes back 0012_links_round1.sql. The moved-from columns hold where an observation sat before the mind moved it to another
-- thing, and nothing else records that, so this refuses while any version row has one. To take the change back anyway, clear them on
-- purpose first (UPDATE observation_versions SET moved_from_entity_id = NULL, moved_from_name = NULL, moved_by = NULL WHERE moved_by IS NOT NULL;
-- the rows stay as plain copies of the words) and run this again.
-- Run it with the program put back to the version without observation moves. Safe to run twice.
DO $$
DECLARE
  held boolean := false;
BEGIN
  -- Dynamic, so the second run (the column already gone) plans nothing against a missing column.
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'observation_versions' AND column_name = 'moved_by') THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM observation_versions WHERE moved_by IS NOT NULL)' INTO held;
  END IF;
  IF held THEN
    RAISE EXCEPTION 'observation_versions holds where observations were moved from; refusing to drop it. Clear the columns on purpose and run this again.';
  END IF;
END
$$;
DROP INDEX IF EXISTS idx_memory_entities_proposed;
ALTER TABLE observation_versions DROP CONSTRAINT IF EXISTS observation_versions_moved_check;
ALTER TABLE observation_versions DROP CONSTRAINT IF EXISTS observation_versions_moved_from_entity_id_fkey;
ALTER TABLE observation_versions
  DROP COLUMN IF EXISTS moved_from_entity_id,
  DROP COLUMN IF EXISTS moved_from_name,
  DROP COLUMN IF EXISTS moved_by;
DELETE FROM schema_migrations WHERE version = '0012';
