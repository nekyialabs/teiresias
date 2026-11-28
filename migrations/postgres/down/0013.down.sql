-- Takes back 0013_links_round2.sql. The two tables hold only where the name pass has got to (a fingerprint, a night's count, an id for each
-- kind of memory), no text and no name, so dropping them loses only that: the pass, if it is put back, starts from the first row.
--
-- The CHECK goes back to "only the mind confirms". A standing row (written by daemon:names, confirmed, no confirmer) would break it, and
-- whether those links stay as offers or go is the mind's to decide, so this refuses while any exists. To take the change back anyway, choose:
--   keep them as offers the mind answers:  UPDATE memory_entities SET status = 'proposed', resolved_at = NULL
--                                           WHERE written_by = 'daemon:names' AND status = 'confirmed' AND confirmed_by IS NULL;
--   or remove them (declined ones stay, as the memory of the no):  DELETE FROM memory_entities
--                                           WHERE written_by = 'daemon:names' AND status = 'confirmed' AND confirmed_by IS NULL;
-- and run this again. Run it with the program put back to the version without the name pass: the version that has it writes standing rows
-- at night while the link_names switch is on. Safe to run twice.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM memory_entities WHERE status = 'confirmed' AND confirmed_by IS NULL AND written_by = 'daemon:names') THEN
    RAISE EXCEPTION 'memory_entities holds links the name pass wrote that stand (confirmed, no confirmer); refusing to take back the CHECK that allows them. Turn them into offers or remove them on purpose (see the top of this file) and run this again.';
  END IF;
END
$$;
DROP TABLE IF EXISTS name_pass_cursor;
DROP TABLE IF EXISTS name_pass_run;
ALTER TABLE memory_entities DROP CONSTRAINT IF EXISTS memory_entities_confirmed_check;
ALTER TABLE memory_entities ADD CONSTRAINT memory_entities_confirmed_check CHECK (
  (status <> 'confirmed') OR (confirmed_by IS NOT NULL) OR (written_by = 'self') OR (written_by LIKE 'self:%')
);
DELETE FROM schema_migrations WHERE version = '0013';
