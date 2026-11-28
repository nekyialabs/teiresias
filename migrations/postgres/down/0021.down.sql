-- Takes back 0021_links_round45.sql: the cursor table, the memory_pair judgments, and the pair_key on daemon_proposals go.
--
-- Offers and judgments of the new shape are the mind's record of what the night found and what it answered, so this refuses while any
-- exists. To take the change back anyway, remove them on purpose and run this again:
--   DELETE FROM daemon_proposals WHERE pair_key IS NOT NULL;   -- (this loses a decline: the pair may be offered again)
--   DELETE FROM judgments WHERE subject_type = 'memory_pair';
-- Run it by hand (psql), BEFORE starting a program older than 0021: the migrator never reads down files, and an older program
-- refuses to start on a database that has a version it has no file for (src/db/migrate.ts). Safe to run twice.
DO $$
BEGIN
  -- (Only while the column is there: on a second run it has gone, and the check has nothing to read.)
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'daemon_proposals' AND column_name = 'pair_key') THEN
    IF EXISTS (SELECT 1 FROM daemon_proposals WHERE pair_key IS NOT NULL) THEN
      RAISE EXCEPTION 'daemon_proposals holds offers of pairs of any kind of memory (pair_key); refusing to drop the column. Remove them on purpose (see the top of this file) and run this again.';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM judgments WHERE subject_type = 'memory_pair') THEN
    RAISE EXCEPTION 'judgments holds memory_pair rows; refusing to take back the CHECK that allows them. Remove them on purpose (see the top of this file) and run this again.';
  END IF;
END
$$;
DROP TABLE IF EXISTS night_link_cursor;
DROP INDEX IF EXISTS idx_judgments_memory_pair_key;
DROP INDEX IF EXISTS idx_judgments_memory_pair_candidate;
ALTER TABLE judgments DROP CONSTRAINT IF EXISTS judgments_subject_check;
ALTER TABLE judgments ADD CONSTRAINT judgments_subject_check CHECK (
  (subject_type IS NULL) OR (subject_type IN ('observation', 'image', 'proposal', 'context', 'entity', 'pair'))
);
DROP TRIGGER IF EXISTS journals_forget_unanswered_pairs ON journals;
DROP TRIGGER IF EXISTS events_forget_unanswered_pairs ON events;
DROP TRIGGER IF EXISTS lessons_forget_unanswered_pairs ON lessons;
DROP TRIGGER IF EXISTS predictions_forget_unanswered_pairs ON predictions;
DROP TRIGGER IF EXISTS inner_entries_forget_unanswered_pairs ON inner_entries;
DROP TRIGGER IF EXISTS threads_forget_unanswered_pairs ON threads;
DROP TRIGGER IF EXISTS tensions_forget_unanswered_pairs ON tensions;
DROP TRIGGER IF EXISTS images_forget_unanswered_pairs ON images;
DROP TRIGGER IF EXISTS identity_forget_unanswered_pairs ON identity;
DROP TRIGGER IF EXISTS compass_forget_unanswered_pairs ON compass;
DROP FUNCTION IF EXISTS daemon_proposals_forget_unanswered_pair();
DROP INDEX IF EXISTS idx_daemon_proposals_pair_key;
ALTER TABLE daemon_proposals DROP COLUMN IF EXISTS pair_key;
DELETE FROM schema_migrations WHERE version = '0021';
