-- Links round 3: memory to memory, for every kind of memory.
--
-- memory_links could name only five kinds of memory as the end a link points to (observations, journals, events, identity, compass), and
-- nine as the end it comes from (those five, threads, tensions, wants, and the feelings a because acts on). Now any memory can be either end,
-- and there are two new kinds of link, for what a memory is to another rather than which came later:
--
--   taught    from a memory to the lesson it taught (a lesson's evidence, said as a link).
--   part_of   from a memory to the larger one it belongs to (an observation to its event, a want to its thread).
--
-- 1. The ends. to_table and from_table now also accept lessons, predictions, images, and (as to) threads, tensions and inner_entries (the wants).
--    relational_state stays a from end only, as it was.
-- 2. The kinds. memory_links_kind_check also lists taught and part_of.
--
-- Nothing is written here and no row changes: a database that never turns the `links` switch on never has a row of the new shape, and a
-- row that was there before still satisfies every CHECK. The lessons' evidence is carried into taught links by
-- scripts/maintenance/link-lesson-evidence.ts, on the mind's word, and by lesson_keep from now on for a mind with `links` on.
ALTER TABLE memory_links DROP CONSTRAINT IF EXISTS memory_links_from_table_check;
ALTER TABLE memory_links ADD CONSTRAINT memory_links_from_table_check CHECK (
  from_table IN ('observations', 'journals', 'events', 'identity', 'compass', 'threads', 'tensions', 'inner_entries', 'relational_state',
                 'lessons', 'predictions', 'images')
);

ALTER TABLE memory_links DROP CONSTRAINT IF EXISTS memory_links_to_table_check;
ALTER TABLE memory_links ADD CONSTRAINT memory_links_to_table_check CHECK (
  to_table IN ('observations', 'journals', 'events', 'identity', 'compass', 'lessons', 'predictions', 'threads', 'tensions', 'inner_entries', 'images')
);

ALTER TABLE memory_links DROP CONSTRAINT IF EXISTS memory_links_kind_check;
ALTER TABLE memory_links ADD CONSTRAINT memory_links_kind_check CHECK (
  (kind IS NULL) OR (kind IN ('continues', 'resolves', 'overturned', 'restates', 'resonates', 'changed_mind', 'kept_despite', 'taught', 'part_of'))
);
