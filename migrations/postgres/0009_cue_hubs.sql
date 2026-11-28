-- How common each memory is, for the cue (docs/cue.md, "Commonness"). A memory that sits close to very many others is
-- generic (a list, a policy note, a routine check-in) and matches almost any message; the cue ranks it a little lower.
--
--   embedding_hubs   one row for each embedded observation or journal that the night pass has looked at: its hub, the mean
--                    cosine to its nearest neighbours among the mind's own observations and journals, how many neighbours
--                    that was (fewer than asked only in a tiny mind; 0 with a null hub for a memory that has no neighbour
--                    of its own model, so it is recorded as checked and not looked at again every tick), and when it was
--                    checked (computed_at). Made by the night's cue-hubs pass (src/daemon/cue-hubs.ts), for a mind whose
--                    `cue` or `laya` switch is on, from the stored vectors alone. No consent switch of its own: nothing is
--                    sent anywhere and no message is read.
--   hub_run          one row: the median hub of the table (what "typical" means for this mind), how many rows it
--                    was taken over, and the night's progress (the local night and how many hubs were computed in
--                    it), so the pass can stop at its nightly cap and carry on at the next tick.
--
-- A hub is a property of the memories alone. Nothing here is, or is derived from, a message, a query, a session or a
-- cue: the cue only reads these tables. Rows follow their embedding: a memory whose vector is deleted loses its hub.

CREATE TABLE embedding_hubs (
  embedding_id text PRIMARY KEY REFERENCES embeddings(id) ON DELETE CASCADE,
  hub          real,
  neighbours   smallint NOT NULL CHECK (neighbours >= 0),
  computed_at  timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX embedding_hubs_computed_at ON embedding_hubs (computed_at);

CREATE TABLE hub_run (
  id          smallint PRIMARY KEY CHECK (id = 1),
  median      real,
  hubs        integer NOT NULL DEFAULT 0 CHECK (hubs >= 0),
  night       date,
  night_rows  integer NOT NULL DEFAULT 0 CHECK (night_rows >= 0),
  computed_at timestamp with time zone
);
