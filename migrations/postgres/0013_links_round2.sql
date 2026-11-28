-- Links round 2: the night name pass. A row it writes stands at once, and the pass keeps a place to resume from.
--
-- 1. A standing row. The name pass (daemon:names; src/daemon/name-pass.ts) reads a memory's words for the names and aliases of the mind's
-- things and links them as low-weight mentions. The owner decided (9 Nov) that these links stand at once: they count straight away, have
-- no confirmer, and the mind can decline any of them. memory_entities already holds that shape except for one CHECK: a confirmed row needs
-- a confirmer or a mind as its writer ("only the mind confirms"). The name pass's row is the one exception, and the CHECK says exactly
-- which: written by daemon:names, read from the words (known_as derived), role mentions. Nothing else a daemon writes may be confirmed.
--
--   status 'confirmed', known_as 'derived', role 'mentions', written_by 'daemon:names', confirmed_by NULL, resolved_at the day it was written.
--
-- A declined row keeps its place (status 'declined', the row stays), so the pass never writes the same link again.
ALTER TABLE memory_entities DROP CONSTRAINT IF EXISTS memory_entities_confirmed_check;
ALTER TABLE memory_entities ADD CONSTRAINT memory_entities_confirmed_check CHECK (
  (status <> 'confirmed') OR (confirmed_by IS NOT NULL) OR (written_by = 'self') OR (written_by LIKE 'self:%')
  OR ((written_by = 'daemon:names') AND (known_as = 'derived') AND (role = 'mentions'))
);

-- 2. Where the name pass is. It is bounded (so many rows a night, so long a tick) and resumable.
--
--   name_pass_run      one row: the fingerprint of the name set the cursors were made under (a new thing, an alias, a rename, a merge or a
--                      moved self anchor makes another, and the pass starts again from the first row, still bounded), the local night and
--                      how many rows it has read in it (the nightly cap), and how many times it has started over. No text and no name.
--   name_pass_cursor   one row for each kind of memory it reads: the last id it has read. The next batch is the rows after it, in id order,
--                      so the first nights work through everything oldest first and later ones read only what is new.
CREATE TABLE name_pass_run (
  id          smallint PRIMARY KEY CHECK (id = 1),
  names_hash  text,
  night       date,
  night_rows  integer NOT NULL DEFAULT 0 CHECK (night_rows >= 0),
  rounds      integer NOT NULL DEFAULT 0 CHECK (rounds >= 0),
  started_at  timestamp with time zone,
  updated_at  timestamp with time zone
);

CREATE TABLE name_pass_cursor (
  mem_table  text PRIMARY KEY CHECK (mem_table IN ('observations', 'journals', 'events', 'lessons', 'predictions', 'inner_entries', 'threads', 'tensions')),
  after_id   text NOT NULL,
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
