-- Takes back 0014_name_pass_laps.sql. The columns hold only where the name pass has got to (cursors and whether a rescan lap is on), no text
-- and no name, so nothing but its place is lost: the pass, put back at 0013, reads from the first row again. The thread and tension cursors
-- are dropped, since 0013 keeps a bare id there and the new ones are "<created_at>|<id>". Safe to run twice.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'name_pass_cursor' AND column_name = 'after_key') THEN
    EXECUTE 'DELETE FROM name_pass_cursor WHERE mem_table IN (''threads'', ''tensions'')';
    EXECUTE 'ALTER TABLE name_pass_cursor RENAME COLUMN after_key TO after_id';
  END IF;
END
$$;
ALTER TABLE name_pass_cursor DROP COLUMN IF EXISTS lap_after, DROP COLUMN IF EXISTS lap_until;
ALTER TABLE name_pass_run DROP COLUMN IF EXISTS lap_active, DROP COLUMN IF EXISTS lap_pending, DROP COLUMN IF EXISTS laps;
DELETE FROM schema_migrations WHERE version = '0014';
