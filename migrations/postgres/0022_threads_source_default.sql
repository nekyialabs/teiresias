-- threads.source: a neutral default.
--
-- The column says where a thread came from. It dates from when this was one mind's server, and the baseline gave it that mind's name as the
-- default. Nothing writes it (the two doors that open a thread, memory/threads.ts and tools/active/thread.ts, leave it out, so every thread
-- has taken the default), and nothing reads it: who wrote a thread is written_by, and how it is known is known_as. So the default does not
-- need to name anyone. It becomes 'mind', the same meaning with no name in it: "the mind's own".
--
-- Only the default changes. Rows already written are not touched: they keep the value they have. Safe to run twice.

ALTER TABLE threads ALTER COLUMN source SET DEFAULT 'mind';
