-- Takes back 0010_cue_passages.sql. The tables hold only the pieces of the mind's own long memories (their offsets in the row, a
-- vector for each, which model made it) and the night's progress, no message and no memory that is not still in its own table, so
-- dropping them loses only that: the cue goes back to scoring a long row by its own vector, and the night pass makes the passages
-- again (with the mind's external_embedding switch on) if the program with it is put back. Run it with the program put back to the
-- version without passages: the version that has them reads this table on every cue while the switch is on (a missing table
-- makes the cue skip the passages and say so in the log) and writes it at night. Safe to run twice.
DROP TABLE IF EXISTS passage_checked;
DROP TABLE IF EXISTS embedding_passages;
DROP TABLE IF EXISTS passage_run;
DELETE FROM schema_migrations WHERE version = '0010';
