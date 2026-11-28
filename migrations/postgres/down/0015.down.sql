-- Takes back 0015_laya_unplugged.sql: makes laya_days again, empty, exactly as 0008_laya_days.sql made it. It cannot bring back the
-- counts that were dropped, or the value of the `laya` switch that was deleted (a mind comes back with the switch off, which is
-- what a mind with no row means). Safe to run twice.
-- Run it by hand (psql), BEFORE starting a program older than 0015: the migrator never reads down files, and an older program
-- refuses to start on a database that has a version it has no file for (src/db/migrate.ts).
CREATE TABLE IF NOT EXISTS laya_days (
  day       date    NOT NULL,
  purpose   text    NOT NULL CHECK (purpose IN ('scribe', 'cue', 'night:job1', 'night:job2', 'night:job3', 'night:w1', 'night:j29')),
  calls     integer NOT NULL DEFAULT 0 CHECK (calls >= 0),
  questions integer NOT NULL DEFAULT 0 CHECK (questions >= 0),
  infer_ms  bigint  NOT NULL DEFAULT 0 CHECK (infer_ms >= 0),
  wait_ms   bigint  NOT NULL DEFAULT 0 CHECK (wait_ms >= 0),
  dropped   integer NOT NULL DEFAULT 0 CHECK (dropped >= 0),
  timeouts  integer NOT NULL DEFAULT 0 CHECK (timeouts >= 0),
  errors    integer NOT NULL DEFAULT 0 CHECK (errors >= 0),
  refused   integer NOT NULL DEFAULT 0 CHECK (refused >= 0),
  PRIMARY KEY (day, purpose)
);
DELETE FROM schema_migrations WHERE version = '0015';
