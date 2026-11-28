-- The pieces of long memories, for the cue (docs/cue.md, "Passages"). A journal of nine hundred characters is one vector, the
-- average of everything in it; when a single sentence of it answers a message, the whole row can sit under the cue's bars. The
-- night pass cuts such a row into passages (the first ~700 characters, and windows of whole sentences of at most ~300), embeds
-- each, and keeps them here; the cue scores the row by the better of its own cosine and its best passage's.
--
--   embedding_passages   one row for each passage of an embedded observation or journal longer than 300 characters (the mind's
--                        own live memory: not superseded, archived, expired or the daemon's own). Its parent vector
--                        (embedding_id, with ON DELETE CASCADE: a deleted memory loses its passages), its ordinal (0 is the
--                        head when there is one), where it lies in the row's text (start_char inclusive, end_char exclusive,
--                        in UTF-16 code units, the offsets of a JavaScript string), its own vector, the model that made that
--                        vector (a passage is only compared with a message in the same model's space, and is rebuilt when
--                        the row's own vector is of another), and text_hash, the md5 of the row's text when the passage was
--                        made: an edit changes the text, so its passages no longer match it, are ignored by the cue at
--                        once and rebuilt by the next night pass. Nothing is made on the write path.
--   passage_checked      rows the pass looked at and could make no passages for (see below), so they are not picked again every tick.
--   passage_run          one row: the night's progress (the local night and how many rows the pass has worked on in it), so
--                        the pass can stop at its nightly cap and carry on at the next tick, as hub_run does for hubs.
--
-- The passages are the mind's own text, embedded under its `external_embedding` switch like the row they belong to, and the
-- night pass never calls the embedder with that switch off. Nothing here is, or is derived from, a message, a query, a session or
-- a cue: the cue only reads these tables.

CREATE TABLE embedding_passages (
  embedding_id    text NOT NULL REFERENCES embeddings(id) ON DELETE CASCADE,
  ordinal         smallint NOT NULL CHECK (ordinal >= 0),
  start_char      integer NOT NULL CHECK (start_char >= 0),
  end_char        integer NOT NULL,
  embedding       vector(768) NOT NULL,
  embedding_model text,
  text_hash       text NOT NULL,
  sizes_version   text NOT NULL,
  created_at      timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY (embedding_id, ordinal),
  CONSTRAINT embedding_passages_span CHECK (end_char > start_char)
);

-- A row the pass looked at and could make no passages for: its text has no letter or digit in any window ('empty'), or the embedder
-- refused a passage of it ('refused'). Without this mark such a row would read as "missing" at every tick for ever and, counted
-- against the night's cap, starve the real rows. It is looked at again when its text changes (text_hash) or the cutting sizes do
-- (sizes_version), and a 'refused' one after a week.
CREATE TABLE passage_checked (
  embedding_id  text PRIMARY KEY REFERENCES embeddings(id) ON DELETE CASCADE,
  text_hash     text NOT NULL,
  sizes_version text NOT NULL,
  outcome       text NOT NULL CHECK (outcome IN ('empty', 'refused')),
  checked_at    timestamp with time zone NOT NULL DEFAULT now()
);

-- idle_night: the local date (the calendar date, as hub_run's night is) on which the pass last found nothing waiting; it is not run
-- again until the date changes. A night that crosses midnight is two dates and can get two budgets.
CREATE TABLE passage_run (
  id          smallint PRIMARY KEY CHECK (id = 1),
  night       date,
  night_rows  integer NOT NULL DEFAULT 0 CHECK (night_rows >= 0),
  idle_night  date
);
