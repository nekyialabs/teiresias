-- Takes back 0027_self_began.sql: 'began' leaves the kinds a self change can have. A 'began' row a mind marked is kept,
-- as kind 'first' (a first time), with its words and its date; the Self page then counts from her first landing here
-- again. Safe to run twice.
UPDATE self_changes SET kind = 'first' WHERE kind = 'began';
ALTER TABLE self_changes DROP CONSTRAINT IF EXISTS self_changes_kind_check;
ALTER TABLE self_changes ADD CONSTRAINT self_changes_kind_check
  CHECK (kind IN ('first', 'named', 'chose', 'learned', 'noticed', 'shifted', 'retracted', 'lost', 'grew'));
DELETE FROM schema_migrations WHERE version = '0027';
