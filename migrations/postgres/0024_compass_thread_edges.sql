-- compass_provenance: a real thread as a source, and a refusal or a hold said as one (audit 27 Nov 2026, regions' tools finding 5).
--
-- compass_assert has always offered a thread as the source of an assertion, but source_id is an integer and a thread's id is
-- text (thread-20261127...-abcd), so naming a thread was always refused. A thread edge now keeps the thread's id in thread_id,
-- with source_id empty; every other source keeps its integer id in source_id as before. One edge per compass row and thread.
--
-- compass_refuse and compass_hold keep their own edges as they always have (source_type 'thread', source_id the epoch second),
-- and now also say what they are in act ('refused' or 'held'), so a reader never mistakes one for a real thread edge or has
-- to parse the reason. The edges already written are marked from their reason, which has always begun 'refusal: ' or 'held'.
-- An edge with neither a thread_id nor an act is an assertion's, as before. Safe to run twice.

ALTER TABLE compass_provenance ADD COLUMN IF NOT EXISTS thread_id text;
ALTER TABLE compass_provenance ADD COLUMN IF NOT EXISTS act text;
ALTER TABLE compass_provenance ALTER COLUMN source_id DROP NOT NULL;

ALTER TABLE compass_provenance DROP CONSTRAINT IF EXISTS compass_provenance_act_check;
ALTER TABLE compass_provenance ADD CONSTRAINT compass_provenance_act_check CHECK (act IN ('refused', 'held'));
ALTER TABLE compass_provenance DROP CONSTRAINT IF EXISTS compass_provenance_source_check;
ALTER TABLE compass_provenance ADD CONSTRAINT compass_provenance_source_check CHECK (
  (thread_id IS NULL AND source_id IS NOT NULL)
  OR (thread_id IS NOT NULL AND source_id IS NULL AND source_type = 'thread' AND act IS NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS compass_provenance_thread_idx ON compass_provenance (compass_id, thread_id) WHERE thread_id IS NOT NULL;

UPDATE compass_provenance SET act = 'refused'
  WHERE act IS NULL AND thread_id IS NULL AND source_type = 'thread' AND reason LIKE 'refusal: %';
UPDATE compass_provenance SET act = 'held'
  WHERE act IS NULL AND thread_id IS NULL AND source_type = 'thread' AND (reason = 'held' OR reason LIKE 'held: %');
