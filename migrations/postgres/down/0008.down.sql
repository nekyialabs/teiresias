-- Takes back 0008_laya_days.sql. The table holds only daily counts of how often minds asked Laya, no state, no question and
-- no answer, so dropping it loses only that tally. Run it with the program put back to the version without Laya's tally:
-- the version that has it writes to laya_days on every request while the switch is on, and a missing table is then logged
-- on each request (the request itself still answers). Safe to run twice.
DROP TABLE IF EXISTS laya_days;
DELETE FROM schema_migrations WHERE version = '0008';
