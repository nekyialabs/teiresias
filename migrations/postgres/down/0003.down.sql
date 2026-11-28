-- Takes 0003 back: the landing log and the client name on tool_log.
--
-- Both only record what happened (the text a mind was handed, and which program called a tool);
-- nothing else reads them to decide anything, so dropping them loses history, not state.
-- Safe to run twice.

ALTER TABLE tool_log DROP CONSTRAINT IF EXISTS tool_log_client_check;
ALTER TABLE tool_log DROP COLUMN IF EXISTS client;
DROP TABLE IF EXISTS landing_log;
DELETE FROM schema_migrations WHERE version = '0003';
