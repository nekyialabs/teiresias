-- The Meaning projection: where each live, embedded memory sits in a
-- two-dimensional picture of what the memories mean, and the themes they fall
-- into. Computed locally, at night, from the vectors already in `embeddings`
-- (src/daemon/meaning.ts); nothing here is written by a tool, and every row
-- can be made again from the vectors, so a damaged table is a night's wait.

-- One row per memory in the picture. A memory that is archived or superseded
-- is not in the next night's picture; one that is deleted leaves with it.
CREATE TABLE meaning_points (
  memory_id   integer NOT NULL,
  x           double precision NOT NULL,
  y           double precision NOT NULL,
  cluster     integer NOT NULL,
  computed_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT meaning_points_pkey PRIMARY KEY (memory_id),
  CONSTRAINT meaning_points_memory_id_fkey FOREIGN KEY (memory_id) REFERENCES observations(id) ON DELETE CASCADE
);
CREATE INDEX idx_meaning_points_cluster ON meaning_points USING btree (cluster);

-- The themes: a short label made from the cluster's own words, where it sits,
-- and how many memories it holds. The id is kept from night to night while the
-- theme is recognisably the same one.
CREATE TABLE meaning_clusters (
  id          integer NOT NULL,
  label       text NOT NULL,
  x           double precision NOT NULL,
  y           double precision NOT NULL,
  size        integer NOT NULL,
  computed_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT meaning_clusters_pkey PRIMARY KEY (id),
  CONSTRAINT meaning_clusters_size_check CHECK (size > 0)
);

-- The last run, one row: what the picture was made from (the fingerprint, so
-- an unchanged night does no work), and what it holds. Counts only.
CREATE TABLE meaning_run (
  id            smallint NOT NULL DEFAULT 1,
  fingerprint   text NOT NULL,
  model         text,
  dimensions    integer,
  total         integer NOT NULL,
  placed        integer NOT NULL,
  unembedded    integer NOT NULL,
  other_model   integer NOT NULL,
  over_cap      integer NOT NULL,
  clusters      integer NOT NULL,
  converged     boolean NOT NULL DEFAULT true,
  duration_ms   integer NOT NULL,
  computed_at   timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT meaning_run_pkey PRIMARY KEY (id),
  CONSTRAINT meaning_run_one_row_check CHECK (id = 1)
);
