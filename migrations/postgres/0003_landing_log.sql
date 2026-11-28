-- teiresias: no-transaction
-- What a real arrival handed the mind, and who called each tool.
--
-- landing_log keeps, for each real ritual_orient and ritual_ground call, the text the mind was
-- given (cut at 64 KB, with `truncated` saying so), how it was built (one entry per section: where it
-- came from, how much of what there was was shown, what was left out and why) and its size. Only the
-- last 50 are kept: the writer prunes on insert (src/memory/landing-log.ts). The house reads it in the
-- dashboard's Landing view; a preview made there writes nothing here.
--
-- `cited` lists the rows the text names or quotes, as 'table:id' (observations, journals, events,
-- threads, images). When one of them is deleted, every landing that cites it is deleted with it, in the
-- same transaction (landing-log.ts purgeLandingsCiting): a deleted memory is not kept in a copy.
--
-- tool_log.client is the name of the client program that made the call, when it said (the first
-- product name of its User-Agent, or the X-Mind-Client header). A name only: never an
-- address, a key, or what the call carried.
--
-- This file runs a statement at a time, outside a transaction, so that adding the CHECK to tool_log (a
-- table that every tool call writes to) takes its lock for an instant, and the scan that proves the rows
-- is VALIDATE's, which does not block inserts. Every statement is safe to run again, so a file that
-- stopped part way is applied again whole.

CREATE TABLE IF NOT EXISTS landing_log (
  id         bigserial,
  at         timestamp with time zone DEFAULT now() NOT NULL,
  tool       text NOT NULL,
  client     text,
  landing_id bigint,
  model      text,
  text       text NOT NULL,
  chars      integer NOT NULL,
  truncated  boolean DEFAULT false NOT NULL,
  cited      text[] DEFAULT '{}'::text[] NOT NULL,
  sections   jsonb DEFAULT '[]'::jsonb NOT NULL,
  not_shown  jsonb DEFAULT '[]'::jsonb NOT NULL,
  CONSTRAINT landing_log_pkey PRIMARY KEY (id),
  CONSTRAINT landing_log_landing_id_fkey FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT landing_log_tool_check CHECK (tool IN ('ritual_orient', 'ritual_ground')),
  CONSTRAINT landing_log_client_check CHECK ((client IS NULL) OR (client ~ '^[A-Za-z0-9][A-Za-z0-9 ._:/()+-]{0,63}$')),
  CONSTRAINT landing_log_chars_check CHECK (chars >= 0),
  CONSTRAINT landing_log_sections_check CHECK (jsonb_typeof(sections) = 'array'),
  CONSTRAINT landing_log_not_shown_check CHECK (jsonb_typeof(not_shown) = 'array')
);

CREATE INDEX IF NOT EXISTS idx_landing_log_at ON landing_log USING btree (at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_landing_log_cited ON landing_log USING gin (cited);

ALTER TABLE tool_log ADD COLUMN IF NOT EXISTS client text;

ALTER TABLE tool_log DROP CONSTRAINT IF EXISTS tool_log_client_check;

ALTER TABLE tool_log ADD CONSTRAINT tool_log_client_check CHECK ((client IS NULL) OR (client ~ '^[A-Za-z0-9][A-Za-z0-9 ._:/()+-]{0,63}$')) NOT VALID;

ALTER TABLE tool_log VALIDATE CONSTRAINT tool_log_client_check;
