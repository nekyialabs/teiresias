-- Takes back 0029_seen_in_search.sql: the stamp goes. The deep pass reads only what it read before (surfaced, read,
-- linked); a memory held from the deep only by being found in search can go there on the next night. Safe to run twice.
ALTER TABLE observations DROP COLUMN IF EXISTS seen_in_search_at;
DELETE FROM schema_migrations WHERE version = '0029';
