-- Takes back 0009_cue_hubs.sql. The tables hold only how common each memory is (a number per memory) and the night's
-- progress, no memory text and no message, so dropping them loses only that: the cue goes back to the order the search
-- gave it, and the night pass recomputes the hubs if the program with it is put back. Run it with the program put back to
-- the version without the hubs: the version that has them reads these tables on every cue while the switch is on (a
-- missing table makes the cue skip the reorder and say so in the log) and writes them at night. Safe to run twice.
DROP TABLE IF EXISTS embedding_hubs;
DROP TABLE IF EXISTS hub_run;
DELETE FROM schema_migrations WHERE version = '0009';
