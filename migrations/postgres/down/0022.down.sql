-- Takes back 0022_threads_source_default.sql. The default of threads.source goes back to what a column with no default does: a thread opened
-- from now on has no source. (The baseline's default was a mind's name, which is the very thing 0022 took out of the schema, so this does not put
-- it back. Nothing reads the column; who wrote a thread is written_by.) No row is changed, and rows written under 0022 keep 'mind'. Safe to run twice.
ALTER TABLE threads ALTER COLUMN source DROP DEFAULT;
DELETE FROM schema_migrations WHERE version = '0022';
