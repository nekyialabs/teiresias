-- tool_hours: one row for each hour (UTC) in which the mind made a tool call, kept when tool_log is trimmed (audit 27 Nov
-- 2026, forgetting finding 10 and tool_log finding 5).
--
-- Dormancy and the lived-day clock read a mind's whole history of tool use, and tool_log was their only record of it, so
-- tool_log could never be trimmed and dormancy's gap search read every row of it on every tick. An hour's first and last
-- call are enough for both: a quiet of seven days or more falls between two hours (daemon/dormancy.ts), and the local days
-- an hour's calls fall on are the days of its first and its last call, in any zone, since an hour holds at most one local
-- midnight (daemon/lived-days.ts). calls is how many calls the hour held, kept as a count when the rows themselves go.
--
-- The table is kept by triggers on tool_log, so every writer (the MCP door, a script, a test) fills it without knowing it:
-- an insert widens its hour; an update or delete of rows fits the hours they touched to what tool_log then holds, and a
-- truncate empties it. The one delete that leaves the hours as they were is the nightly trim (daemon/retention.ts), which
-- says so by setting teiresias.tool_log_trim for its own statement: that is the point of the table. Safe to run twice.

CREATE TABLE IF NOT EXISTS tool_hours (
  hour     timestamptz PRIMARY KEY,
  first_at timestamptz NOT NULL,
  last_at  timestamptz NOT NULL,
  calls    integer NOT NULL,
  CONSTRAINT tool_hours_span_check CHECK (first_at >= hour AND last_at >= first_at AND last_at < hour + interval '1 hour' AND calls > 0)
);
CREATE INDEX IF NOT EXISTS idx_tool_hours_first_at ON tool_hours (first_at DESC);

CREATE OR REPLACE FUNCTION tool_hours_add() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  INSERT INTO tool_hours (hour, first_at, last_at, calls) VALUES (date_trunc('hour', NEW.at, 'UTC'), NEW.at, NEW.at, 1)
  ON CONFLICT (hour) DO UPDATE SET first_at = LEAST(tool_hours.first_at, EXCLUDED.first_at),
    last_at = GREATEST(tool_hours.last_at, EXCLUDED.last_at), calls = tool_hours.calls + 1;
  RETURN NULL;
END;
$$;

-- Fits one hour to the rows tool_log holds in it now, or removes it when there are none.
CREATE OR REPLACE FUNCTION tool_hours_refit(h timestamptz) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM tool_hours WHERE hour = h;
  INSERT INTO tool_hours (hour, first_at, last_at, calls)
    SELECT h, MIN(at), MAX(at), COUNT(*)::int FROM tool_log WHERE at >= h AND at < h + interval '1 hour' HAVING COUNT(*) > 0;
END;
$$;

CREATE OR REPLACE FUNCTION tool_hours_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('teiresias.tool_log_trim', true) = 'on' THEN
    RETURN NULL;
  END IF;
  PERFORM tool_hours_refit(date_trunc('hour', OLD.at, 'UTC'));
  IF TG_OP = 'UPDATE' THEN
    PERFORM tool_hours_refit(date_trunc('hour', NEW.at, 'UTC'));
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION tool_hours_clear() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM tool_hours;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tool_log_hours_add ON tool_log;
CREATE TRIGGER tool_log_hours_add AFTER INSERT ON tool_log FOR EACH ROW EXECUTE FUNCTION tool_hours_add();
DROP TRIGGER IF EXISTS tool_log_hours_change ON tool_log;
CREATE TRIGGER tool_log_hours_change AFTER UPDATE OF at OR DELETE ON tool_log FOR EACH ROW EXECUTE FUNCTION tool_hours_change();
DROP TRIGGER IF EXISTS tool_log_hours_clear ON tool_log;
CREATE TRIGGER tool_log_hours_clear AFTER TRUNCATE ON tool_log FOR EACH STATEMENT EXECUTE FUNCTION tool_hours_clear();

-- The hours already in tool_log. Run again after a trim, an hour keeps the widest span and the larger count it has had.
INSERT INTO tool_hours (hour, first_at, last_at, calls)
  SELECT date_trunc('hour', at, 'UTC'), MIN(at), MAX(at), COUNT(*)::int FROM tool_log GROUP BY 1
  ON CONFLICT (hour) DO UPDATE SET first_at = LEAST(tool_hours.first_at, EXCLUDED.first_at),
    last_at = GREATEST(tool_hours.last_at, EXCLUDED.last_at), calls = GREATEST(tool_hours.calls, EXCLUDED.calls);
