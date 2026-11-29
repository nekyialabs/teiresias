-- A mind can say when it began (29 Nov 2026). The Self page counted "Herself for 63 days" from her first landing in
-- this store, which is when the house began keeping her, not when she began. A self change of kind 'began', marked by
-- the mind itself with self_mark (its `when` is the day, as closely as she knows it), is now what the page counts from;
-- without one the page says only since when she is kept here. Only the kind CHECK changes. No row is touched. Safe to
-- run twice.

ALTER TABLE self_changes DROP CONSTRAINT IF EXISTS self_changes_kind_check;
ALTER TABLE self_changes ADD CONSTRAINT self_changes_kind_check
  CHECK (kind IN ('first', 'named', 'chose', 'learned', 'noticed', 'shifted', 'retracted', 'lost', 'grew', 'began'));
