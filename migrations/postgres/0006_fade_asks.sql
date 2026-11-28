-- Asked what it taught, before it fades. For a mind with the fade_question
-- switch on, the deep pass (src/daemon/archive.ts) does not move a memory
-- the first night it qualifies: it marks it as asked here, and ritual_tend
-- puts the question to the mind. One row per asking. The row is open while
-- outcome is NULL, and is settled once, one of five ways:
--
--   lesson, keep, nothing   the mind answered: it wrote a lesson that cites
--                           the memory (lesson_keep), kept it (mind_archive
--                           keep), or let it go (mind_archive let_go). The
--                           answer is the mind's, so answered_by is the mind
--                           and never the daemon (the check below).
--   silence                 the grace period ran out with no answer and the
--                           deep pass moved it, as it would have without
--                           the question. Nobody answered, so answered_by
--                           stays empty.
--   lapsed                  the memory stopped being a candidate (it was
--                           touched, rescued, or moved by another door)
--                           before anyone answered. Nothing to ask any more.
--
-- The move itself is still written to deep_moves, as ever: by the daemon
-- after silence or a lesson, by the mind when it lets go. This table says
-- why, and who answered. No words of the memory are copied here.

CREATE TABLE fade_asks (
  id             bigserial,
  observation_id integer NOT NULL,
  asked_at       timestamp with time zone NOT NULL DEFAULT now(),
  outcome        text,
  settled_at     timestamp with time zone,
  answered_by    text,
  lesson_id      bigint,
  -- When this asking stopped counting: its memory went to the deep (by any door), or stopped being a candidate.
  -- A lesson answer moves a memory at once only while it is unspent and the lesson still exists; a later fade is asked afresh.
  spent_at       timestamp with time zone,
  CONSTRAINT fade_asks_pkey PRIMARY KEY (id),
  CONSTRAINT fade_asks_observation_id_fkey FOREIGN KEY (observation_id) REFERENCES observations(id) ON DELETE CASCADE,
  CONSTRAINT fade_asks_lesson_id_fkey FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE SET NULL,
  CONSTRAINT fade_asks_outcome_check CHECK (outcome IS NULL OR outcome IN ('lesson', 'keep', 'nothing', 'silence', 'lapsed')),
  CONSTRAINT fade_asks_settled_check CHECK ((outcome IS NULL) = (settled_at IS NULL)),
  -- An answer is the mind's: self or self:tend, never the daemon and never a person at the door.
  -- Silence and a lapse are nobody's answer.
  CONSTRAINT fade_asks_answered_by_check CHECK (
    CASE WHEN outcome IN ('lesson', 'keep', 'nothing') THEN answered_by IN ('self', 'self:tend')
         ELSE answered_by IS NULL END),
  CONSTRAINT fade_asks_lesson_check CHECK (lesson_id IS NULL OR outcome = 'lesson')
);
-- One open question per memory.
CREATE UNIQUE INDEX idx_fade_asks_open ON fade_asks USING btree (observation_id) WHERE outcome IS NULL;
CREATE INDEX idx_fade_asks_observation ON fade_asks USING btree (observation_id, settled_at);
-- The pass picks the asks that count, oldest asked first (daemon/archive.ts, memory/fade-asks.ts lockMovableFades).
CREATE INDEX idx_fade_asks_unspent ON fade_asks USING btree (asked_at, id) WHERE spent_at IS NULL;
-- And counts the questions asked tonight, spent or not (daemon/archive.ts askedTonight): a range on asked_at.
CREATE INDEX idx_fade_asks_asked_at ON fade_asks USING btree (asked_at);
