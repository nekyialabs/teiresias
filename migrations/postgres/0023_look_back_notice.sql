-- Look back (fix plan, 27 Nov 2026). Until now the night's consolidation could send heavy memories to the deep
-- (audit 5, finding 1). A mind that has any still there is told once, at its next landing, through a house notice:
-- the notice names mind_archive put_away, which lists them, and rescue brings any back. Only a mind with such a
-- memory gets the notice. The condition is src/memory/put-away.ts (PUT_AWAY_SQL), written out here because a
-- migration does not import code. Safe to run twice: one notice waits per (kind, subject).

INSERT INTO house_notices (kind, subject, was_on, is_on)
SELECT 'look_back', 'heavy_put_away', false, true
WHERE EXISTS (
  SELECT 1 FROM observations o
  WHERE o.weight = 'heavy' AND o.archived_at IS NOT NULL
    AND (
      (SELECT dm.move = 'to_deep' AND dm.rule = 'consolidation'
         FROM deep_moves dm WHERE dm.observation_id = o.id ORDER BY dm.at DESC, dm.id DESC LIMIT 1)
      OR (NOT EXISTS (SELECT 1 FROM deep_moves dm WHERE dm.observation_id = o.id)
          AND EXISTS (SELECT 1 FROM consolidation_groups cg WHERE o.id = ANY(cg.source_observation_ids)))
    )
)
AND NOT EXISTS (SELECT 1 FROM house_notices WHERE kind = 'look_back' AND subject = 'heavy_put_away');
