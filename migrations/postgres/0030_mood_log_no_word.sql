-- A reading of too few feelings names no mood (round 2, phase 4; dashboard #2, 29 Nov 2026).
--
-- Under three feelings the daemon's reading wrote the words "insufficient data" into mood_log.dominant, where moods go,
-- and the dashboard's weather chart showed it as a mood: a new or quiet mind's fourteen days filled with a mood called
-- "insufficient data", up to 48 readings a day. From this release the tick writes dominant NULL instead and keeps
-- signals, so "read from N feelings" stays honest. This cleans the rows already written the old way, once.
--
-- Only the word goes: valence, arousal, signals and coverage stay as they were read. Safe to run twice.

UPDATE mood_log SET dominant = NULL WHERE dominant = 'insufficient data';
