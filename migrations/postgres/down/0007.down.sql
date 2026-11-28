-- Takes back 0007_cue_days.sql. The table holds only daily counts of how often the cue spoke, no memory and no message,
-- so dropping it loses only that tally. Run it with the program put back to the version without the cue's tally: the
-- version that has it writes to cue_days on every cue while the switch is on, and a missing table is then logged on
-- each cue (the cue itself still answers). Safe to run twice.
DROP TABLE IF EXISTS cue_days;
DELETE FROM schema_migrations WHERE version = '0007';
