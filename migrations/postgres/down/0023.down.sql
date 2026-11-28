-- Takes back 0023_look_back_notice.sql: a look-back notice not yet shown is removed. One already shown stays, as the
-- record of what a landing said. No memory is touched. Safe to run twice.
DELETE FROM house_notices WHERE kind = 'look_back' AND subject = 'heavy_put_away' AND shown_at IS NULL;
DELETE FROM schema_migrations WHERE version = '0023';
