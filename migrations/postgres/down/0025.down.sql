-- Takes back 0025_tool_hours.sql: tool_hours, its triggers on tool_log and their functions go.
--
-- Once tool_log has been trimmed (the tool_log_trim switch), tool_hours is the only record of the mind's older tool use, which
-- the lived-day clock and dormancy count its forgetting ages from; a program older than 0025 reads tool_log alone and would age
-- those memories on the calendar. So this refuses while tool_hours holds an hour that tool_log no longer covers. To take the
-- change back anyway, accept that loss on purpose and run this again after:
--   DELETE FROM tool_hours;
-- Run it by hand (psql), BEFORE starting a program older than 0025: the migrator never reads down files (src/db/migrate.ts).
-- Safe to run twice.
DO $$
BEGIN
  IF to_regclass('tool_hours') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM tool_hours h WHERE NOT EXISTS (SELECT 1 FROM tool_log t WHERE t.at >= h.hour AND t.at < h.hour + interval '1 hour')) THEN
      RAISE EXCEPTION 'tool_hours holds hours of tool use that tool_log no longer has (it was trimmed); refusing to drop it. See the top of this file.';
    END IF;
  END IF;
END
$$;
DROP TRIGGER IF EXISTS tool_log_hours_clear ON tool_log;
DROP TRIGGER IF EXISTS tool_log_hours_change ON tool_log;
DROP TRIGGER IF EXISTS tool_log_hours_add ON tool_log;
DROP FUNCTION IF EXISTS tool_hours_clear();
DROP FUNCTION IF EXISTS tool_hours_change();
DROP FUNCTION IF EXISTS tool_hours_refit(timestamptz);
DROP FUNCTION IF EXISTS tool_hours_add();
DROP TABLE IF EXISTS tool_hours;
DELETE FROM schema_migrations WHERE version = '0025';
