-- Embedding backfill (27 Nov 2026, the optimisation plan's A5). The backfill takes the 20 oldest live observations
-- with no vector each tick, and a failed embed is retried next tick. Twenty rows the embedder always refuses would
-- then take the whole allowance every tick for good, and no newer row would ever get its vector. Each failed try is
-- counted here (an outage is not: that is the embedder's, not the row's); after 3 a row is tried once a day, so the
-- rows behind it go first. A row that embeds, or is deleted, loses its count. No memory is touched. Safe to run twice.

CREATE TABLE IF NOT EXISTS embed_attempts (
  observation_id integer PRIMARY KEY REFERENCES observations(id) ON DELETE CASCADE,
  tries          integer NOT NULL DEFAULT 1,
  last_tried_at  timestamp with time zone NOT NULL DEFAULT now(),
  last_error     text
);
