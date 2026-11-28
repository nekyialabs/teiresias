-- Takes back 0016_observations_touched_at_index.sql: drops the index on observations.touched_at. It holds no data of its own (it is
-- built from the table), so nothing is lost; the night links pass goes back to reading the table for its edited-since test.
-- A plain DROP INDEX, not CONCURRENTLY, so that this file can be run as one script (a concurrent drop refuses to run in a transaction
-- block, which a script of several statements is). The lock it takes is short: it only removes the index.
-- Safe to run twice.
DROP INDEX IF EXISTS idx_observations_touched_at;
DELETE FROM schema_migrations WHERE version = '0016';
