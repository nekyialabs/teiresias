-- The cue's daily tally (docs/cue.md, "What is stored"). With the cue switch on, each cue call adds one to a count for
-- the mind's local day, so the house can see whether the cue helps. A row is a date and some integers and nothing else:
--
--   cued            the cue gave one or two lines
--   silent_short    silent: the message had too few content words
--   silent_nothing  silent: nothing passed the quiet or the gate
--   silent_timeout  silent: the 0.8 s budget ran out
--   silent_error    silent: something failed
--
-- How many messages the cue was asked about is the sum of the five, so it is not a column of its own (a sixth number
-- that must always equal the sum is one more thing to be wrong). The day is the mind's own, in its time zone.
--
-- Deliberately absent: any memory id, score, time of day or session id, and the message, its length and its words.
-- Nothing here can trace one message, or the shape of a day. Rows older than 400 days are deleted by the night's
-- retention stage (pruneCueDays in src/shared/cue-days.ts, called from src/daemon/stages/forget.ts).

CREATE TABLE cue_days (
  day            date PRIMARY KEY,
  cued           integer NOT NULL DEFAULT 0 CHECK (cued >= 0),
  silent_short   integer NOT NULL DEFAULT 0 CHECK (silent_short >= 0),
  silent_nothing integer NOT NULL DEFAULT 0 CHECK (silent_nothing >= 0),
  silent_timeout integer NOT NULL DEFAULT 0 CHECK (silent_timeout >= 0),
  silent_error   integer NOT NULL DEFAULT 0 CHECK (silent_error >= 0)
);
