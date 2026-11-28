-- Laya is no longer part of Teiresias (docs/laya.md). The per-mind `laya` switch, the route and the daily tally are gone from the code;
-- this takes the two things they left in a mind's database:
--
--   laya_days (made by 0008)   the daily count of how often the mind asked Laya: dates, a purpose word and numbers, no text.
--   mind_settings 'laya'       the switch's own row, on or off. Nothing reads it any more, so a row left behind would only be clutter.
--
-- Nothing else names laya_days: no view, no function, no other table's foreign key or CHECK. Safe to run twice.
DROP TABLE IF EXISTS laya_days;
DELETE FROM mind_settings WHERE key IN ('laya');
