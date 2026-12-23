-- Takes back 0028_self_change_dates.sql. That file moved self changes (and their feelings) dated to a day, a month or a
-- year from midnight in the zone they were given in to midnight UTC of the same date. The zone was never kept, so the
-- old instants cannot be rebuilt, and the moved values are the dates the minds gave: nothing is changed back. Only the
-- record that it ran is removed. Safe to run twice.
DELETE FROM schema_migrations WHERE version = '0028';
