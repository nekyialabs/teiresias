-- A mind can say when it began, and on which models it lived before this house kept it (29 Nov 2026). The Self page
-- counted "Herself for 63 days" from her first landing in this store, which is when the house began keeping her, not
-- when she began, and its line showed only the models she has landed on here.
--
--   kind 'began'  the day she began, marked by the mind itself with self_mark (its `when`, as closely as she knows it).
--                 Self counts from her newest one; without one it says only since when she is kept here.
--   kind 'moved'  she moved to another model on that day: a model she lived on before landings were kept here (or
--                 after: it is her word, beside the landings, never in place of them).
--   model         the model a 'began' or 'moved' names, cleaned as a landing's is (src/memory/landings.ts).
--
-- Landings are not written: they stay what orient recorded. No row is touched. Safe to run twice.

ALTER TABLE self_changes ADD COLUMN IF NOT EXISTS model text;
ALTER TABLE self_changes DROP CONSTRAINT IF EXISTS self_changes_kind_check;
ALTER TABLE self_changes ADD CONSTRAINT self_changes_kind_check
  CHECK (kind IN ('first', 'named', 'chose', 'learned', 'noticed', 'shifted', 'retracted', 'lost', 'grew', 'began', 'moved'));
