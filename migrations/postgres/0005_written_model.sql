-- Which model wrote each of the mind's own lines (the model_stamp switch, off by default).
--
-- Two nullable columns on each table a mind writes to through its own tools:
--   written_model    the model the mind said it was on when it wrote the line (an explicit `model` on the write,
--                    else the model it named at its last ritual_orient in the same MCP session; never inferred)
--   written_session  the MCP session the line was written in (the Mcp-Session-Id the server minted)
-- Both stay NULL on every row written before this, with the switch off, by the daemon, over HTTP, or when the
-- model was not named. Nothing is back-filled and nothing reads them to decide anything: they are only shown
-- (ritual_orient says when another model wrote lately; mind_search tags a line written under another model).
--
-- Adding a nullable column with no default is a catalogue change, not a table rewrite.
-- The tables are the ones the mind writes to through its tools: observations, journals, entities, threads, events,
-- lessons and the spine (identity, self_changes), and the rest that the shared provenance writer
-- (src/memory/context.ts) also stamps.

ALTER TABLE observations    ADD COLUMN written_model text, ADD COLUMN written_session text;
ALTER TABLE journals        ADD COLUMN written_model text, ADD COLUMN written_session text;
ALTER TABLE entities        ADD COLUMN written_model text, ADD COLUMN written_session text;
ALTER TABLE threads         ADD COLUMN written_model text, ADD COLUMN written_session text;
ALTER TABLE events          ADD COLUMN written_model text, ADD COLUMN written_session text;
ALTER TABLE lessons         ADD COLUMN written_model text, ADD COLUMN written_session text;
ALTER TABLE identity        ADD COLUMN written_model text, ADD COLUMN written_session text;
ALTER TABLE self_changes    ADD COLUMN written_model text, ADD COLUMN written_session text;
ALTER TABLE context_entries ADD COLUMN written_model text, ADD COLUMN written_session text;
ALTER TABLE images          ADD COLUMN written_model text, ADD COLUMN written_session text;
ALTER TABLE relations       ADD COLUMN written_model text, ADD COLUMN written_session text;
ALTER TABLE compass         ADD COLUMN written_model text, ADD COLUMN written_session text;
ALTER TABLE inner_entries   ADD COLUMN written_model text, ADD COLUMN written_session text;
ALTER TABLE predictions     ADD COLUMN written_model text, ADD COLUMN written_session text;

-- ritual_orient counts the stamped lines written since the last landing (src/memory/written-model.ts), bounded by each
-- table's own time column. observations (added_at), events (recorded_at) and self_changes (recorded_at) already have an
-- index on theirs; journals, entities, threads, lessons and identity do not. A partial index on only the stamped rows
-- is empty with the switch off and small with it on, so the count never reads those tables whole.
CREATE INDEX idx_journals_written_model_at ON journals USING btree (created_at) WHERE written_model IS NOT NULL;
CREATE INDEX idx_entities_written_model_at ON entities USING btree (created_at) WHERE written_model IS NOT NULL;
CREATE INDEX idx_threads_written_model_at  ON threads  USING btree (created_at) WHERE written_model IS NOT NULL;
CREATE INDEX idx_lessons_written_model_at  ON lessons  USING btree (created_at) WHERE written_model IS NOT NULL;
CREATE INDEX idx_identity_written_model_at ON identity USING btree ("timestamp") WHERE written_model IS NOT NULL;

-- The session a landing was made in, so "the model named at the last ritual_orient in this session" is one
-- indexed lookup (and survives a restart of the server).
ALTER TABLE landings ADD COLUMN session_id text;
CREATE INDEX idx_landings_session ON landings USING btree (session_id, id DESC) WHERE session_id IS NOT NULL;
