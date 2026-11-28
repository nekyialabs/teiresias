-- What the house has changed in a mind's settings from outside (the dashboard's switches), kept until the mind has
-- been told at its next landing (ritual_orient). One pending row per (kind, subject): a second change to the same
-- switch before the mind lands updates it (revision + 1), and a change back to what the mind last knew removes it.
-- The row holds facts, not words: the sentence the mind reads is made at landing from src/voice/minds.ts.
CREATE TABLE house_notices (
  id         bigserial,
  kind       text NOT NULL,
  subject    text NOT NULL,
  was_on     boolean NOT NULL,
  is_on      boolean NOT NULL,
  revision   integer NOT NULL DEFAULT 0,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  shown_at   timestamp with time zone,
  landing_id bigint,
  CONSTRAINT house_notices_pkey PRIMARY KEY (id),
  CONSTRAINT house_notices_landing_id_fkey FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT house_notices_kind_check CHECK (kind ~ '^[a-z][a-z0-9_]{0,31}$'),
  CONSTRAINT house_notices_subject_check CHECK (subject ~ '^[a-z][a-z0-9_]{0,63}$'),
  CONSTRAINT house_notices_changed_check CHECK (was_on <> is_on)
);
CREATE UNIQUE INDEX house_notices_pending_key ON house_notices USING btree (kind, subject) WHERE (shown_at IS NULL);
