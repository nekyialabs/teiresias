-- Links rounds 4 and 5: the night reads and keeps links, and the mind judges the pairs.
--
-- 1. Where an offer of a pair of any two memories lives. A night link offer is a daemon_proposals row of type link, and its two ends were
-- always observations (from_obs_id, to_obs_id). Since links round 3 any memory can be an end, so an offer of a journal, a lesson, an event
-- ... needs a place for its ends without touching the offers that are there. The smallest change is one column:
--
--   pair_key   NULL for every offer made so far (observation to observation, which is still read from the two ids). For any other pair it
--              is the two ends, each "table:id", sorted and joined by "|" ("journals:12|observations:7"): the same text whichever way
--              round the pair is looked at, so "was this pair ever offered" is one indexed lookup. The direction (which end is from, which
--              is to) and the kind live in `detail` ({ends: [{t, id}, {t, id}], kind, source}). An end that is an observation is also set in
--              from_obs_id / to_obs_id, so a closed entity still holds the offer and deleting the observation still takes an unanswered one.
--
-- A no stays a no: an offer the mind answered ("rejected" and "accepted") stays with its pair_key whatever becomes of either memory (the
-- id is never used again); one never answered ("pending", or "expired") goes with a memory that is deleted, as 0017 does for an
-- observation, by a trigger on every other kind of memory that can be an end.
ALTER TABLE daemon_proposals ADD COLUMN pair_key text;
CREATE INDEX idx_daemon_proposals_pair_key ON daemon_proposals USING btree (pair_key) WHERE (pair_key IS NOT NULL);

CREATE FUNCTION daemon_proposals_forget_unanswered_pair() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  k text := TG_TABLE_NAME || ':' || OLD.id::text;
BEGIN
  DELETE FROM daemon_proposals
  WHERE pair_key IS NOT NULL AND status IN ('pending', 'expired')
    AND (left(pair_key, length(k) + 1) = k || '|' OR right(pair_key, length(k) + 1) = '|' || k);
  RETURN OLD;
END;
$$;

CREATE TRIGGER journals_forget_unanswered_pairs AFTER DELETE ON journals FOR EACH ROW EXECUTE FUNCTION daemon_proposals_forget_unanswered_pair();
CREATE TRIGGER events_forget_unanswered_pairs AFTER DELETE ON events FOR EACH ROW EXECUTE FUNCTION daemon_proposals_forget_unanswered_pair();
CREATE TRIGGER lessons_forget_unanswered_pairs AFTER DELETE ON lessons FOR EACH ROW EXECUTE FUNCTION daemon_proposals_forget_unanswered_pair();
CREATE TRIGGER predictions_forget_unanswered_pairs AFTER DELETE ON predictions FOR EACH ROW EXECUTE FUNCTION daemon_proposals_forget_unanswered_pair();
CREATE TRIGGER inner_entries_forget_unanswered_pairs AFTER DELETE ON inner_entries FOR EACH ROW EXECUTE FUNCTION daemon_proposals_forget_unanswered_pair();
CREATE TRIGGER threads_forget_unanswered_pairs AFTER DELETE ON threads FOR EACH ROW EXECUTE FUNCTION daemon_proposals_forget_unanswered_pair();
CREATE TRIGGER tensions_forget_unanswered_pairs AFTER DELETE ON tensions FOR EACH ROW EXECUTE FUNCTION daemon_proposals_forget_unanswered_pair();
CREATE TRIGGER images_forget_unanswered_pairs AFTER DELETE ON images FOR EACH ROW EXECUTE FUNCTION daemon_proposals_forget_unanswered_pair();
CREATE TRIGGER identity_forget_unanswered_pairs AFTER DELETE ON identity FOR EACH ROW EXECUTE FUNCTION daemon_proposals_forget_unanswered_pair();
CREATE TRIGGER compass_forget_unanswered_pairs AFTER DELETE ON compass FOR EACH ROW EXECUTE FUNCTION daemon_proposals_forget_unanswered_pair();

-- 2. What the night weighed. A pair of observations is a judgments row of subject_type 'pair' (two bigint ids). A pair with any other kind
-- of memory cannot be told by two numbers (journal 5 and observation 5), so it is a row of subject_type 'memory_pair' with no ids: what
-- it says is in `cited` (candidate: "journals:12", pair: "journals:12|observations:7", mode, the decider's features), and the same two
-- indexes find it. judgments_pair_check already holds this shape (no b id unless the type is pair).
ALTER TABLE judgments DROP CONSTRAINT judgments_subject_check;
ALTER TABLE judgments ADD CONSTRAINT judgments_subject_check CHECK (
  (subject_type IS NULL) OR (subject_type IN ('observation', 'image', 'proposal', 'context', 'entity', 'pair', 'memory_pair'))
);
CREATE INDEX idx_judgments_memory_pair_candidate ON judgments USING btree ((cited ->> 'candidate')) WHERE (subject_type = 'memory_pair');
CREATE INDEX idx_judgments_memory_pair_key ON judgments USING btree ((cited ->> 'pair')) WHERE (subject_type = 'memory_pair');

-- 3. Where the night's walk through old journals is. One row for each mode (the key is "journals:shadow" or "journals:on"), so a mind that
-- watches in shadow and then switches on walks its old journals again for real. after_id is the last journal read (never reset: the
-- walk goes oldest first and, once at the end, reads nothing); night and night_rows are the dream date and how many it read in it, the
-- nightly bound.
CREATE TABLE night_link_cursor (
  cursor_key text PRIMARY KEY CHECK (cursor_key IN ('journals:shadow', 'journals:on')),
  after_id   bigint NOT NULL DEFAULT 0 CHECK (after_id >= 0),
  night      text,
  night_rows integer NOT NULL DEFAULT 0 CHECK (night_rows >= 0),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
