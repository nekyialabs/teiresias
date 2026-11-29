-- Takes back 0027_self_began.sql: 'began' and 'moved' leave the kinds a self change can have, and the model column goes.
-- A row a mind marked is kept, as kind 'first' (a first time), with its words and its date; the model it named is put
-- into its words first, so nothing she said is lost. The Self page then counts from her first landing here again.
-- Safe to run twice.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'self_changes' AND column_name = 'model') THEN
    UPDATE self_changes SET what = what || ' (on ' || model || ')' WHERE kind IN ('began', 'moved') AND model IS NOT NULL;
  END IF;
END $$;
UPDATE self_changes SET kind = 'first' WHERE kind IN ('began', 'moved');
ALTER TABLE self_changes DROP CONSTRAINT IF EXISTS self_changes_kind_check;
ALTER TABLE self_changes ADD CONSTRAINT self_changes_kind_check
  CHECK (kind IN ('first', 'named', 'chose', 'learned', 'noticed', 'shifted', 'retracted', 'lost', 'grew'));
ALTER TABLE self_changes DROP COLUMN IF EXISTS model;
DELETE FROM schema_migrations WHERE version = '0027';
