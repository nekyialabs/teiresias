-- Takes back 0002_house_notices.sql. Refuses while a notice is waiting to be shown to the mind: dropping the table
-- then would mean the mind is never told of a change made to its settings. Let the mind land first (or delete the
-- pending rows on purpose). Safe to run twice.
DO $$
DECLARE
  pending integer;
BEGIN
  IF to_regclass('house_notices') IS NOT NULL THEN
    -- Dynamic, so this still parses once the table is gone (a second run).
    EXECUTE 'SELECT count(*) FROM house_notices WHERE shown_at IS NULL' INTO pending;
    IF pending > 0 THEN
      RAISE EXCEPTION 'house_notices has changes the mind has not been told of yet; let it land first, or delete the pending rows on purpose';
    END IF;
  END IF;
END
$$;
DROP TABLE IF EXISTS house_notices;
DELETE FROM schema_migrations WHERE version = '0002';
