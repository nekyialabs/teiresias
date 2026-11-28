-- Laya's daily tally (docs/laya.md, "What is stored"). With the laya switch on, each request a mind makes to the house's
-- local decision model is added to a row for the mind's local day and the purpose it gave. A row is a date, one word from
-- a fixed list, and numbers, and nothing else:
--
--   calls      requests sent on to Laya (answered, timed out or failed: all three are calls)
--   questions  questions in those requests
--   infer_ms   milliseconds spent inside Laya for those calls (a call cut off at its deadline counts up to the cut)
--   wait_ms    milliseconds those requests waited in the house's queue before being sent
--   dropped    waited past their deadline and were dropped, never sent
--   timeouts   sent, and cut off at their deadline
--   errors     sent, and Laya was down, refused or failed
--   refused    turned away before the queue: a limit, a malformed field, or a full queue (only when the purpose was one
--              on the list; a request too broken to name its purpose is not counted anywhere)
--
-- The purpose is the one place the caller chooses something, so the table holds it to the list the route accepts
-- (src/shared/laya.ts, LAYA_PURPOSES): nothing a mind or a hook wrote can reach this table as a word. Adding a purpose
-- later is a migration, on purpose.
--
-- Deliberately absent: the state, the questions, the answers, Laya's error text, any id, any score and any time of day.
-- Nothing here can trace one request, or the shape of a day. Rows older than 400 days are deleted by the night's
-- retention stage (pruneLayaDays in src/shared/laya-days.ts, called from src/daemon/stages/forget.ts).

CREATE TABLE laya_days (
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
