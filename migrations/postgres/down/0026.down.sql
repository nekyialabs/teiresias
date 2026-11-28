-- Takes back 0026_embed_attempts.sql: the counts of failed embeds go, and the backfill tries every row every tick
-- again. No memory is touched. Safe to run twice.
DROP TABLE IF EXISTS embed_attempts;
DELETE FROM schema_migrations WHERE version = '0026';
