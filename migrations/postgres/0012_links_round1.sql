-- Links round 1: an observation moved to another thing keeps where it sat, and the offers waiting for an answer have an index.
--
-- 1. observation_versions is the edit history mind_edit keeps: one row for each time an observation was changed, with the words it
-- had before. Moving an observation to another thing (mind_edit move_to) is the same kind of event, and the one fact the table could
-- not hold is which thing it sat on. These three columns are that fact, set only on a row a move wrote:
--
--   moved_from_entity_id  the thing it sat on before. ON DELETE SET NULL: if that thing is deleted later the row stays and the name
--                         below still says where it was.
--   moved_from_name       that thing's name at the time of the move.
--   moved_by              who moved it ('self' or 'self:<door>'), the shape the removals ledger holds.
--
-- A move row repeats the observation's words, weight and emotion as they were (a move changes none of them). The retention pass keeps
-- the newest 20 versions of an observation and prunes the rest; it leaves a move row alone, so the history of where something sat is
-- never the thing that is pruned.
ALTER TABLE observation_versions
  ADD COLUMN moved_from_entity_id integer,
  ADD COLUMN moved_from_name      text,
  ADD COLUMN moved_by             text;
ALTER TABLE observation_versions
  ADD CONSTRAINT observation_versions_moved_from_entity_id_fkey FOREIGN KEY (moved_from_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  ADD CONSTRAINT observation_versions_moved_check CHECK (
    ((moved_from_name IS NULL) = (moved_by IS NULL))
    AND ((moved_from_entity_id IS NULL) OR (moved_from_name IS NOT NULL))
    AND ((moved_by IS NULL) OR (moved_by ~ '^(self|http)(:[a-z][a-z0-9_.-]{0,79})?$'))
  );

-- 2. The offers a pass made that the mind has not answered (memory_entities.status = 'proposed') are listed in graph_look walk proposed
-- and in ritual_tend, newest first. They are few next to the rows of every other status, so the index holds only them.
CREATE INDEX idx_memory_entities_proposed ON memory_entities USING btree (created_at DESC, id DESC) WHERE (status = 'proposed');
