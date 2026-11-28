-- Memories link to things: memory_entities (docs: notes "everything links to anything", step 2).
--
-- One row says that one memory (any kind that has an id: an observation, a journal, a lesson, a want ...) is ABOUT an entity, or only
-- MENTIONS it. It generalises thread_entities and event_participants: those two keep their own tables and roles, this one is for the
-- rest, and for the kinds that had no way to reach a thing at all.
--
-- Many to many from the start. One journal can be about Casey, Mary and the cue, and mention Laya and vale: that is several rows, and
-- the key is (memory kind, memory id, entity, role), never the memory alone. Each row carries a weight (0 to 1): a journal about six
-- things is less about each than a journal about one.
--
--   mem_table    which kind of memory: the table it lives in (the CHECK lists every kind that has an id).
--   mem_id       its id, as text (some tables have text ids: threads, tensions), kept canonical for number ids ("07" is "7").
--   entity_id    the thing. ON DELETE CASCADE: a deleted entity takes its rows; a merge repoints them (shared/surgery.ts).
--   role         'about' (it is what the memory is about) or 'mentions' (it only comes up).
--   weight       how much, 0 to 1.
--   status       'confirmed' (the mind's, or the mind agreed), 'proposed' (the daemon read it from the words and it stands until
--                the mind answers) or 'declined' (the mind said no; the row stays so the same link is never proposed again).
--   known_as     'lived' (the mind wrote it) or 'derived' (a pass read it from the words).
--   written_by   'self' or 'self:<door>' or 'daemon:<pass>' (daemon:names is the name pass to come), the memory_links shape.
--   confirmed_by the mind, when it answered a proposal.
--   resolved_at  when it was answered (confirmed or declined).
--
-- A memory deleted takes its rows: the delete paths call dropLinksOf (memory/links.ts), which drops these too and records it in the
-- removals ledger. The trigger at the foot is the backstop for a kind with no delete door of its own in the program (events, lessons,
-- predictions, wants, the spine) and for any delete to come: it drops the rows quietly, so no row is ever left naming a memory that
-- is gone.

CREATE TABLE memory_entities (
  id           bigserial,
  mem_table    text NOT NULL,
  mem_id       text NOT NULL,
  entity_id    integer NOT NULL,
  role         text NOT NULL DEFAULT 'about',
  weight       real NOT NULL DEFAULT 1,
  status       text NOT NULL DEFAULT 'confirmed',
  known_as     text NOT NULL DEFAULT 'lived',
  written_by   text NOT NULL,
  confirmed_by text,
  created_at   timestamp with time zone DEFAULT now() NOT NULL,
  resolved_at  timestamp with time zone,
  CONSTRAINT memory_entities_pkey PRIMARY KEY (id),
  CONSTRAINT memory_entities_entity_id_fkey FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE CASCADE,
  CONSTRAINT memory_entities_key UNIQUE (mem_table, mem_id, entity_id, role),
  CONSTRAINT memory_entities_mem_table_check CHECK (mem_table IN ('observations', 'journals', 'events', 'lessons', 'predictions', 'inner_entries', 'threads', 'tensions', 'identity', 'compass', 'images', 'relational_state')),
  CONSTRAINT memory_entities_mem_id_check CHECK (btrim(mem_id) <> ''),
  CONSTRAINT memory_entities_role_check CHECK (role IN ('about', 'mentions')),
  CONSTRAINT memory_entities_weight_check CHECK ((weight >= 0) AND (weight <= 1)),
  CONSTRAINT memory_entities_status_check CHECK (status IN ('confirmed', 'proposed', 'declined')),
  CONSTRAINT memory_entities_known_as_check CHECK (known_as IN ('lived', 'derived')),
  CONSTRAINT memory_entities_written_by_check CHECK ((written_by = 'self') OR (written_by ~ '^(self|daemon):[a-z][a-z0-9_]{0,31}$')),
  CONSTRAINT memory_entities_daemon_check CHECK ((written_by LIKE 'daemon:%') = (known_as = 'derived')),
  CONSTRAINT memory_entities_confirmed_by_check CHECK ((confirmed_by IS NULL) OR (confirmed_by = 'self') OR (confirmed_by LIKE 'self:%')),
  -- Only the mind confirms: a confirmed row was written by the mind or confirmed by it.
  CONSTRAINT memory_entities_confirmed_check CHECK ((status <> 'confirmed') OR (confirmed_by IS NOT NULL) OR (written_by = 'self') OR (written_by LIKE 'self:%'))
);
CREATE INDEX idx_memory_entities_entity ON memory_entities USING btree (entity_id);
CREATE INDEX idx_memory_entities_memory ON memory_entities USING btree (mem_table, mem_id);

CREATE FUNCTION memory_entities_forget() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM memory_entities WHERE mem_table = TG_TABLE_NAME AND mem_id = OLD.id::text;
  RETURN OLD;
END;
$$;

CREATE TRIGGER observations_forget_entities AFTER DELETE ON observations FOR EACH ROW EXECUTE FUNCTION memory_entities_forget();
CREATE TRIGGER journals_forget_entities AFTER DELETE ON journals FOR EACH ROW EXECUTE FUNCTION memory_entities_forget();
CREATE TRIGGER events_forget_entities AFTER DELETE ON events FOR EACH ROW EXECUTE FUNCTION memory_entities_forget();
CREATE TRIGGER lessons_forget_entities AFTER DELETE ON lessons FOR EACH ROW EXECUTE FUNCTION memory_entities_forget();
CREATE TRIGGER predictions_forget_entities AFTER DELETE ON predictions FOR EACH ROW EXECUTE FUNCTION memory_entities_forget();
CREATE TRIGGER inner_entries_forget_entities AFTER DELETE ON inner_entries FOR EACH ROW EXECUTE FUNCTION memory_entities_forget();
CREATE TRIGGER threads_forget_entities AFTER DELETE ON threads FOR EACH ROW EXECUTE FUNCTION memory_entities_forget();
CREATE TRIGGER tensions_forget_entities AFTER DELETE ON tensions FOR EACH ROW EXECUTE FUNCTION memory_entities_forget();
CREATE TRIGGER identity_forget_entities AFTER DELETE ON identity FOR EACH ROW EXECUTE FUNCTION memory_entities_forget();
CREATE TRIGGER compass_forget_entities AFTER DELETE ON compass FOR EACH ROW EXECUTE FUNCTION memory_entities_forget();
CREATE TRIGGER images_forget_entities AFTER DELETE ON images FOR EACH ROW EXECUTE FUNCTION memory_entities_forget();
CREATE TRIGGER relational_state_forget_entities AFTER DELETE ON relational_state FOR EACH ROW EXECUTE FUNCTION memory_entities_forget();
