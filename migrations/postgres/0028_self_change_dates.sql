-- A self change dated to a day, a month or a year keeps the date the mind gave (cross-system audit, 29 Nov 2026: the
-- date rule). Such a date is a calendar date, not a moment, and is kept at midnight UTC of that date, as the affect
-- stream already keeps a memory's source_date. Until now self_mark kept it at midnight in the zone given with it, so
-- 2026-09-15 given in Europe/London was kept as 2026-09-14 23:00 UTC, and the reply and the Self page, which read it in
-- UTC, said 14 Sep.
--
-- Each such row not already at midnight UTC is moved to midnight UTC of its date:
--   a change kept with a happening (episode_record's changed) by that happening's own zone, which says the date exactly;
--   any other by the nearest midnight UTC, which is the date given for every zone from UTC-12 to UTC+12.
-- The feeling a self_mark kept with the change (affect, organ 'self') is moved the same way. A row at midnight UTC, a
-- change dated to the hour or the minute, and every other table are not touched. Safe to run twice.

UPDATE self_changes s
   SET changed_at = ((s.changed_at AT TIME ZONE ev.tz)::date)::timestamp AT TIME ZONE 'UTC'
  FROM events ev
 WHERE ev.id = s.event_id AND ev.tz IS NOT NULL AND s.organ = 'episode'
   AND s.changed_precision IN ('day', 'month', 'year', 'era')
   AND (s.changed_at AT TIME ZONE 'UTC')::time <> '00:00';

UPDATE self_changes
   SET changed_at = date_trunc('day', (changed_at AT TIME ZONE 'UTC') + interval '12 hours') AT TIME ZONE 'UTC'
 WHERE changed_precision IN ('day', 'month', 'year', 'era')
   AND (changed_at AT TIME ZONE 'UTC')::time <> '00:00';

UPDATE affect
   SET felt_at = date_trunc('day', (felt_at AT TIME ZONE 'UTC') + interval '12 hours') AT TIME ZONE 'UTC'
 WHERE organ = 'self' AND felt_precision IN ('day', 'month', 'year', 'era')
   AND (felt_at AT TIME ZONE 'UTC')::time <> '00:00';
