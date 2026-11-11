-- Reverses 0002_catalog.up.sql. Dropping a table drops its indexes, policies
-- and grants with it.
DROP TABLE catalog_sync;
DROP TABLE printing_migration;
DROP TABLE printing;
DROP TABLE oracle_card;
DROP TABLE card_set;

-- Left in place when someone else installed it (a superuser, where the owning
-- role could not): it is theirs to remove.
DO $$
BEGIN
  DROP EXTENSION IF EXISTS pg_trgm;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'pg_trgm was installed by another role and is left in place';
END
$$;

-- The job queue's own schema (pgboss), which the worker creates when it first
-- starts, is not part of these migrations and is left in place. To remove it
-- once no worker is running: DROP SCHEMA pgboss CASCADE;
