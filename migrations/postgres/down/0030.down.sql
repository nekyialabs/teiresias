-- Takes back 0030_mood_log_no_word.sql: a reading of fewer than three feelings is named "insufficient data" again, as
-- the old tick wrote it (it wrote that word exactly when signals was under three). Safe to run twice.
UPDATE mood_log SET dominant = 'insufficient data' WHERE dominant IS NULL AND signals < 3;
DELETE FROM schema_migrations WHERE version = '0030';
