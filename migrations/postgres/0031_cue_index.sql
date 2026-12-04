-- The cue's index (docs/cue.md, "The index"): a small map of what a mind keeps, so a mind knows what is in its memory without
-- having to think to search. Made at night, for a mind whose `cue_index` switch is on, by the night's index pass
-- (src/daemon/cue-index.ts), from what is already stored: the vectors and words of the mind's own live observations and
-- journals, and how much is kept on each of its things. No model is called and nothing leaves the machine. Read by the landing
-- (ritual_orient's "What you keep") and by the name hint, whose tripwires gain the topics' words.
--
--   cue_index_topics   one row for each topic: the memories that mean alike, gathered in the stored vectors, with a short label made
--                      from their own words, the words a message has to hold to point at it (`words`), how many memories it holds
--                      (and how many of them are journals), and the first and last day among them, in the mind's own time zone.
--                      `id` is its place, 1 the largest; the rows are made again each night.
--   cue_index_things   the busiest things the mind keeps, by how many of its live memories are on them or about them, with the
--                      last day one of those was touched. A thing that is deleted takes its row with it.
--   cue_index_run      one row: the night it was last made, the embedding model it read, how many memories the topics were made
--                      from, how many live memories there were in all, how many were over the cap, how long it took, and its
--                      version (new at every write of the topics, so the hint knows when its copy of them is stale).
--
-- Everything here is made from the mind's own memories and from nothing else: no message, query, session or cue is read or kept.
-- A word in a label or in `words` is held by at least two memories, and is never a thing's name. It is all made again from the
-- memories each night; a hard delete drops at once every topic whose words the deleted memory held, and turning the switch off
-- empties all three tables at the next tick.

CREATE TABLE cue_index_topics (
  id          integer PRIMARY KEY CHECK (id > 0),
  label       text NOT NULL,
  words       text[] NOT NULL DEFAULT '{}',
  memories    integer NOT NULL CHECK (memories >= 0),
  journals    integer NOT NULL CHECK (journals >= 0),
  first_day   date,
  last_day    date,
  computed_at timestamp with time zone NOT NULL
);

CREATE TABLE cue_index_things (
  entity_id   integer PRIMARY KEY REFERENCES entities(id) ON DELETE CASCADE,
  place       integer NOT NULL CHECK (place > 0),
  kept        integer NOT NULL CHECK (kept >= 0),
  last_day    date,
  computed_at timestamp with time zone NOT NULL
);

CREATE TABLE cue_index_run (
  id          smallint PRIMARY KEY CHECK (id = 1),
  night       date,
  model       text,
  memories    integer NOT NULL DEFAULT 0 CHECK (memories >= 0),
  live        integer NOT NULL DEFAULT 0 CHECK (live >= 0),
  over_cap    integer NOT NULL DEFAULT 0 CHECK (over_cap >= 0),
  topics      integer NOT NULL DEFAULT 0 CHECK (topics >= 0),
  things      integer NOT NULL DEFAULT 0 CHECK (things >= 0),
  duration_ms integer NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  version     text NOT NULL,
  computed_at timestamp with time zone
);
