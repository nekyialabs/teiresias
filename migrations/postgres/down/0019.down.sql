-- Takes back 0019_links_round3.sql. The three CHECKs go back to what they were: five kinds of memory as the end a link points to, nine as
-- the end it comes from, and the seven kinds of link before taught and part_of.
--
-- A link of the new shape (an end that is a lesson, prediction or image, a `to` that is a thread, tension or want, or a kind taught or
-- part_of) would break them, and whether those links go is the mind's to decide, so this refuses while any exists. To take the change
-- back anyway, remove them on purpose and run this again:
--   DELETE FROM memory_links
--    WHERE kind IN ('taught', 'part_of')
--       OR from_table IN ('lessons', 'predictions', 'images')
--       OR to_table IN ('lessons', 'predictions', 'threads', 'tensions', 'inner_entries', 'images');
-- A taught link carried over from a lesson's evidence can be made again from the lesson (the evidence column was never emptied), by
-- the backfill, once the program is put forward again. Run this with the program put back to the version without links round 3: the
-- version that has it writes taught links when a lesson with evidence is kept, for a mind with `links` on. Safe to run twice.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM memory_links
    WHERE kind IN ('taught', 'part_of')
       OR from_table IN ('lessons', 'predictions', 'images')
       OR to_table IN ('lessons', 'predictions', 'threads', 'tensions', 'inner_entries', 'images')
  ) THEN
    RAISE EXCEPTION 'memory_links holds links of the kinds round 3 added (taught, part_of, or an end that is a lesson, prediction, image, or a thread, tension or want as the end pointed to); refusing to take back the CHECKs that allow them. Remove them on purpose (see the top of this file) and run this again.';
  END IF;
END
$$;
ALTER TABLE memory_links DROP CONSTRAINT IF EXISTS memory_links_from_table_check;
ALTER TABLE memory_links ADD CONSTRAINT memory_links_from_table_check CHECK (
  from_table IN ('observations', 'journals', 'events', 'identity', 'compass', 'threads', 'tensions', 'inner_entries', 'relational_state')
);
ALTER TABLE memory_links DROP CONSTRAINT IF EXISTS memory_links_to_table_check;
ALTER TABLE memory_links ADD CONSTRAINT memory_links_to_table_check CHECK (
  to_table IN ('observations', 'journals', 'events', 'identity', 'compass')
);
ALTER TABLE memory_links DROP CONSTRAINT IF EXISTS memory_links_kind_check;
ALTER TABLE memory_links ADD CONSTRAINT memory_links_kind_check CHECK (
  (kind IS NULL) OR (kind IN ('continues', 'resolves', 'overturned', 'restates', 'resonates', 'changed_mind', 'kept_despite'))
);
DELETE FROM schema_migrations WHERE version = '0019';
