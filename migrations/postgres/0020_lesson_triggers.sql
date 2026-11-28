-- Lesson triggers (docs/cue.md, "Lesson triggers"): a lesson that fires on a tool call, matched by code, through Claude Code's PreToolUse hook.
-- Many of a mind's slips are not memories it could not recall but a mechanical moment (writing a clock time without having run `date`, naming a
-- Discord id it never looked up, `git stash` in a worktree others share). A trigger belongs to one kept lesson and says which call should bring it
-- back; the hook matches it with patterns, no model and no meaning, and holds the call once with the lesson's words. Off by default: the per-mind
-- switch `lesson_triggers` (with `lessons` on too). Nothing here is written unless the mind keeps a trigger.
--
-- lesson_triggers
--   lesson_id             the kept lesson it belongs to. One trigger for a lesson (a second replaces it); a lesson that is deleted takes it along.
--                         A lesson that is retired stops its trigger: the house hands the hook triggers of kept lessons only.
--   tool_pattern          a JavaScript regular expression on the tool's name ("^(Edit|Write)$", or an MCP tool's full name).
--   input_pattern         a regular expression on the JSON text of the tool's input (tool_input).
--   unless_tool_pattern   with unless_input_pattern: if a call matching both was made earlier in the same turn, the trigger does not fire.
--   unless_input_pattern  (both or neither)
--   unless_group          with unless_known: the capture group of input_pattern whose text is checked, 1 to 9.
--   unless_known          with unless_group: the values that are known, a JSON array of strings. The trigger fires when a matched value is not in it.
--   action                'remind' (hold the call once, let the retry through) or 'stop' (hold it every time).
-- The patterns are checked to compile, and to be at most 300 characters, by the program before they are stored; the table holds the sizes.
--
-- lesson_trigger_fired
--   One row each time the hook says a trigger held a call: which lesson, which trigger, what it did, when, and the session as the first 32 hex
--   characters of the SHA-256 of the session id (the id itself is never stored). Deliberately absent: the tool's name, the tool's input, anything
--   the call said or any pattern. The lesson id says which lesson it was; that is all. A deleted trigger leaves the row with trigger_id null.
--   Rows older than 400 days are deleted by the night's retention stage (pruneLessonTriggerFired in src/memory/lesson-triggers.ts).

CREATE TABLE lesson_triggers (
  id                   bigserial PRIMARY KEY,
  lesson_id            bigint NOT NULL UNIQUE REFERENCES lessons(id) ON DELETE CASCADE,
  tool_pattern         text NOT NULL,
  input_pattern        text NOT NULL,
  unless_tool_pattern  text,
  unless_input_pattern text,
  unless_group         integer,
  unless_known         jsonb,
  action               text NOT NULL DEFAULT 'remind',
  created_at           timestamp with time zone NOT NULL DEFAULT now(),
  updated_at           timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT lesson_triggers_action_check CHECK (action IN ('remind', 'stop')),
  CONSTRAINT lesson_triggers_pattern_check CHECK (
    char_length(tool_pattern) BETWEEN 1 AND 300 AND char_length(input_pattern) BETWEEN 1 AND 300
    AND (unless_tool_pattern IS NULL OR char_length(unless_tool_pattern) BETWEEN 1 AND 300)
    AND (unless_input_pattern IS NULL OR char_length(unless_input_pattern) BETWEEN 1 AND 300)
  ),
  CONSTRAINT lesson_triggers_unless_check CHECK ((unless_tool_pattern IS NULL) = (unless_input_pattern IS NULL)),
  CONSTRAINT lesson_triggers_known_check CHECK (
    (unless_group IS NULL) = (unless_known IS NULL)
    AND (unless_group IS NULL OR unless_group BETWEEN 1 AND 9)
    AND (unless_known IS NULL OR (jsonb_typeof(unless_known) = 'array' AND jsonb_array_length(unless_known) <= 200))
  )
);

CREATE TABLE lesson_trigger_fired (
  id         bigserial PRIMARY KEY,
  lesson_id  bigint NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  trigger_id bigint REFERENCES lesson_triggers(id) ON DELETE SET NULL,
  action     text NOT NULL,
  fired_at   timestamp with time zone NOT NULL DEFAULT now(),
  session    text,
  CONSTRAINT lesson_trigger_fired_action_check CHECK (action IN ('remind', 'stop')),
  CONSTRAINT lesson_trigger_fired_session_check CHECK (session IS NULL OR session ~ '^[0-9a-f]{32}$')
);
CREATE INDEX idx_lesson_trigger_fired_lesson ON lesson_trigger_fired USING btree (lesson_id, fired_at DESC);
CREATE INDEX idx_lesson_trigger_fired_at ON lesson_trigger_fired USING btree (fired_at);
