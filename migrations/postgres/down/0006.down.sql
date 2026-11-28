-- Takes back 0006_fade_asks.sql. THIS MUST GO WITH THE CODE'S ROLLBACK: the version of the program that has the fade
-- question reads and writes fade_asks unconditionally (the deep pass's move, consolidation's move, keep and every
-- archive door settle asks in the same statement as the move), so dropping the table under that code breaks archiving
-- for every mind, switch on or off. Run this only after the program is put back to the version without it; the
-- updater's put-back restores both together.
--
-- The table holds when a memory was asked about and how it was answered; dropping it forgets those answers, but the
-- lessons, keeps and moves they point at are kept in their own tables and the deep ledger. A memory still waiting out
-- its grace period is then moved by the older deep pass on its ordinary rule. Safe to run twice.
DROP TABLE IF EXISTS fade_asks;
DELETE FROM schema_migrations WHERE version = '0006';
