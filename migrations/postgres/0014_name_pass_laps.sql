-- The name pass keeps new rows first and rescans for new names in a lap of its own (links round 2, review).
--
-- Migration 0013 gave the pass one cursor per kind and started every cursor over whenever the set of names changed. With a nightly cap
-- (3,000 rows) a large mind that adds a thing most days would never get past the old rows to its newer ones. So there are two walks:
--
--   forward   name_pass_cursor.after_key: the last row read. Never reset: each night the rows after it (what is new, and at first
--             everything) are read before anything else.
--   a lap     when the names change, the rows the forward walk has already passed are read again, with the names as they are now, from
--             what is left of the night's budget after the forward walk. name_pass_cursor.lap_after is where the lap is, lap_until the
--             forward cursor when the lap began (rows after it are the forward walk's). A change during a lap does not restart it:
--             name_pass_run.lap_pending marks that one more lap is needed once this one is done.
--
-- after_key is the last row's key: its id for the kinds with a number id; for threads and tensions, whose ids are text with a time
-- and a random tail, "<created_at>|<id>", so the order (created_at, id) is exact and a row made in the same second as the cursor's row
-- is never skipped. 0013 kept the bare id for those two: their cursors are dropped here, and they are read from the start once.
ALTER TABLE name_pass_cursor RENAME COLUMN after_id TO after_key;
ALTER TABLE name_pass_cursor ADD COLUMN lap_after text, ADD COLUMN lap_until text;
DELETE FROM name_pass_cursor WHERE mem_table IN ('threads', 'tensions');
ALTER TABLE name_pass_run
  ADD COLUMN lap_active  boolean NOT NULL DEFAULT false,
  ADD COLUMN lap_pending boolean NOT NULL DEFAULT false,
  ADD COLUMN laps        integer NOT NULL DEFAULT 0 CHECK (laps >= 0);
