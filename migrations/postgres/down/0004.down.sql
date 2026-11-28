-- Takes back 0004_meaning_projection.sql. Nothing in these tables is a
-- mind's own: every row is derived from `embeddings` and is made again by the
-- next night's pass (or by the first night after 0004 is applied again), so
-- dropping them loses nothing that cannot be recomputed. Safe to run twice.
DROP TABLE IF EXISTS meaning_points;
DROP TABLE IF EXISTS meaning_clusters;
DROP TABLE IF EXISTS meaning_run;
DELETE FROM schema_migrations WHERE version = '0004';
