-- Search's top three count as seen, for the deep pass only (the house's answer to question 1 of the cross-system audit,
-- 29 Nov 2026; behind the mind's own search_seen switch, off for every mind).
--
-- Since 25 Oct being shown in search is not being used (Simon): mind_search writes no access, so a memory a mind only
-- ever finds by searching was untouched to the deep pass and went to the deep (the 2 Oct reason, 610 memories read in
-- the month before they were archived, came back for those). The house's answer: yes, but only search's top three.
--
--   seen_in_search_at   when this memory was last among the first three memories a mind_search showed, for a mind
--                       with search_seen on. Read only by the deep pass, as one more kind of touch beside surfaced,
--                       read and linked. Never access_count, ranking, novelty, the orphan pass or anything else.
--
-- Nothing is written here: the column starts empty. Safe to run twice.

ALTER TABLE observations ADD COLUMN IF NOT EXISTS seen_in_search_at timestamp with time zone;
