-- A no stays a no: deleting a memory no longer erases the offers the mind answered about it.
--
-- daemon_proposals.from_obs_id and to_obs_id were ON DELETE CASCADE (0001_baseline.sql). Deleting an observation took every proposal
-- that named it, whatever its status, so a decline the mind had made ("rejected") went with the memory, and with it the record that the
-- pair had been offered and refused. They are now ON DELETE SET NULL: the row stays, with that side empty, and keeps what the mind
-- decided and when (status, reason, resolved_at, co_count_at_resolution, detail). The columns have always been nullable.
--
-- What is kept and what goes: an offer that was answered ("rejected" and "accepted") is a decision and stays. An offer that was never
-- answered ("pending") or that lapsed ("expired") has nothing left to decide or to guard once one of its memories is gone, so it still
-- goes with the memory, as it did: a BEFORE DELETE trigger on observations removes those, so a pending offer never survives with a
-- side missing for the mind to be shown. Every other status is kept.
--
-- Readers: every query that reads these columns compares them to a memory's id or joins to observations on them (LEFT JOIN where it
-- shows the text), so a NULL side matches nothing and shows no text. A kept offer with a side gone is not shown as a pair again
-- (it matches no co_surfacing row, the rows for a deleted memory being gone too) and is never made pending again.
--
-- The constraints are added NOT VALID and then validated, so the table is not held while it is scanned.
ALTER TABLE daemon_proposals DROP CONSTRAINT daemon_proposals_from_obs_id_fkey;
ALTER TABLE daemon_proposals DROP CONSTRAINT daemon_proposals_to_obs_id_fkey;
ALTER TABLE daemon_proposals
  ADD CONSTRAINT daemon_proposals_from_obs_id_fkey FOREIGN KEY (from_obs_id) REFERENCES observations(id) ON DELETE SET NULL NOT VALID,
  ADD CONSTRAINT daemon_proposals_to_obs_id_fkey FOREIGN KEY (to_obs_id) REFERENCES observations(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE daemon_proposals VALIDATE CONSTRAINT daemon_proposals_from_obs_id_fkey;
ALTER TABLE daemon_proposals VALIDATE CONSTRAINT daemon_proposals_to_obs_id_fkey;

CREATE FUNCTION daemon_proposals_unanswered_forget() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM daemon_proposals
  WHERE (from_obs_id = OLD.id OR to_obs_id = OLD.id) AND status IN ('pending', 'expired');
  RETURN OLD;
END;
$$;

CREATE TRIGGER observations_forget_unanswered_proposals BEFORE DELETE ON observations FOR EACH ROW EXECUTE FUNCTION daemon_proposals_unanswered_forget();
