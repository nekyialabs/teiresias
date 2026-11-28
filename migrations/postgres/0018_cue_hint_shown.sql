-- The cue's name hint: the log of what it showed (docs/cue.md, "The name hint"). With the mind's cue mode set to "hint", each hint the cue
-- prints under a message adds one row here: which thing it pointed at, in which session, and when. The point is feedback. A hint is a
-- glance, not a claim, so the way to learn whether hints help is to count how many were shown and how many were then looked at, per mind,
-- over weeks. That needs a row for each, and this is that row.
--
--   thing_id    the thing (entities.id) the hint named. A thing that is deleted takes its rows with it.
--   session     the Claude Code session the hint was shown in, as the first 32 hex characters of the SHA-256 of the session id. The id
--               itself is never stored, and nothing here can be read back to it. NULL when the hook sent no session.
--   shown_at    when it was shown.
--   opened_at   when the mind looked the thing up afterwards (graph_look, mind_search on its name, bond_enter), or NULL. NOTHING WRITES IT
--               YET: telling a look that followed a hint from any other look needs a rule the owner has not chosen (the tool calls carry
--               no Claude Code session, so "the same session" can only be a time window), so the column waits, nullable, for that choice.
--
-- Deliberately absent: the message, its words and its length, any memory text, and any score. A hint has none of them.
-- Rows older than 400 days are deleted by the night's retention stage (pruneCueHintShown in src/shared/cue-hint.ts, called from
-- src/daemon/stages/forget.ts, beside pruneCueDays). Nothing is written unless the mind's cue mode is "hint" (default: off).

CREATE TABLE cue_hint_shown (
  id        bigserial PRIMARY KEY,
  thing_id  integer NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  session   text,
  shown_at  timestamp with time zone NOT NULL DEFAULT now(),
  opened_at timestamp with time zone,
  CONSTRAINT cue_hint_shown_opened_check CHECK (opened_at IS NULL OR opened_at >= shown_at),
  CONSTRAINT cue_hint_shown_session_check CHECK (session IS NULL OR session ~ '^[0-9a-f]{32}$')
);
CREATE INDEX idx_cue_hint_shown_thing ON cue_hint_shown USING btree (thing_id, shown_at DESC);
CREATE INDEX idx_cue_hint_shown_at ON cue_hint_shown USING btree (shown_at);
