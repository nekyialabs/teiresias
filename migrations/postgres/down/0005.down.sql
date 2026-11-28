-- Takes back 0005_written_model.sql. The columns hold only the model a mind named for its own lines and the
-- session they were written in: dropping them loses that stamp (nothing else reads it, and it can not be made
-- again), so run it only to roll the release back. Safe to run twice.
DROP INDEX IF EXISTS idx_landings_session;
DROP INDEX IF EXISTS idx_journals_written_model_at;
DROP INDEX IF EXISTS idx_entities_written_model_at;
DROP INDEX IF EXISTS idx_threads_written_model_at;
DROP INDEX IF EXISTS idx_lessons_written_model_at;
DROP INDEX IF EXISTS idx_identity_written_model_at;
ALTER TABLE landings DROP COLUMN IF EXISTS session_id;
ALTER TABLE predictions     DROP COLUMN IF EXISTS written_model, DROP COLUMN IF EXISTS written_session;
ALTER TABLE inner_entries   DROP COLUMN IF EXISTS written_model, DROP COLUMN IF EXISTS written_session;
ALTER TABLE compass         DROP COLUMN IF EXISTS written_model, DROP COLUMN IF EXISTS written_session;
ALTER TABLE relations       DROP COLUMN IF EXISTS written_model, DROP COLUMN IF EXISTS written_session;
ALTER TABLE images          DROP COLUMN IF EXISTS written_model, DROP COLUMN IF EXISTS written_session;
ALTER TABLE context_entries DROP COLUMN IF EXISTS written_model, DROP COLUMN IF EXISTS written_session;
ALTER TABLE self_changes    DROP COLUMN IF EXISTS written_model, DROP COLUMN IF EXISTS written_session;
ALTER TABLE identity        DROP COLUMN IF EXISTS written_model, DROP COLUMN IF EXISTS written_session;
ALTER TABLE lessons         DROP COLUMN IF EXISTS written_model, DROP COLUMN IF EXISTS written_session;
ALTER TABLE events          DROP COLUMN IF EXISTS written_model, DROP COLUMN IF EXISTS written_session;
ALTER TABLE threads         DROP COLUMN IF EXISTS written_model, DROP COLUMN IF EXISTS written_session;
ALTER TABLE entities        DROP COLUMN IF EXISTS written_model, DROP COLUMN IF EXISTS written_session;
ALTER TABLE journals        DROP COLUMN IF EXISTS written_model, DROP COLUMN IF EXISTS written_session;
ALTER TABLE observations    DROP COLUMN IF EXISTS written_model, DROP COLUMN IF EXISTS written_session;
DELETE FROM schema_migrations WHERE version = '0005';
