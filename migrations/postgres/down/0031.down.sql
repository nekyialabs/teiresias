-- Takes back 0031_cue_index.sql: the cue's index and its night's record. Nothing is lost that the night cannot make again from the
-- memories: every row here is derived from them. A `cue_index` row in mind_settings is left where it is (with nothing to read it, it
-- does nothing). Safe to run twice.
DROP TABLE IF EXISTS cue_index_run;
DROP TABLE IF EXISTS cue_index_things;
DROP TABLE IF EXISTS cue_index_topics;
DELETE FROM schema_migrations WHERE version = '0031';
