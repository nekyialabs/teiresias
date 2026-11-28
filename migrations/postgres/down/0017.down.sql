-- Takes back 0017_proposals_keep_declines.sql: the trigger goes, and the two foreign keys on daemon_proposals are ON DELETE CASCADE
-- again, as 0001_baseline.sql had them: deleting a memory then takes every offer that names it, answered or not.
-- It cannot tell the offers 0017 kept with a side emptied from offers that never had that side (a proposal of many kinds has no
-- second memory), so it leaves them as they are; an emptied side points at nothing and costs nothing. Nothing is deleted here.
-- Safe to run twice.
-- Run it by hand (psql), BEFORE starting a program older than 0017: the migrator never reads down files, and an older program
-- refuses to start on a database that has a version it has no file for (src/db/migrate.ts).
DROP TRIGGER IF EXISTS observations_forget_unanswered_proposals ON observations;
DROP FUNCTION IF EXISTS daemon_proposals_unanswered_forget();
ALTER TABLE daemon_proposals DROP CONSTRAINT IF EXISTS daemon_proposals_from_obs_id_fkey;
ALTER TABLE daemon_proposals DROP CONSTRAINT IF EXISTS daemon_proposals_to_obs_id_fkey;
ALTER TABLE daemon_proposals
  ADD CONSTRAINT daemon_proposals_from_obs_id_fkey FOREIGN KEY (from_obs_id) REFERENCES observations(id) ON DELETE CASCADE NOT VALID,
  ADD CONSTRAINT daemon_proposals_to_obs_id_fkey FOREIGN KEY (to_obs_id) REFERENCES observations(id) ON DELETE CASCADE NOT VALID;
ALTER TABLE daemon_proposals VALIDATE CONSTRAINT daemon_proposals_from_obs_id_fkey;
ALTER TABLE daemon_proposals VALIDATE CONSTRAINT daemon_proposals_to_obs_id_fkey;
DELETE FROM schema_migrations WHERE version = '0017';
