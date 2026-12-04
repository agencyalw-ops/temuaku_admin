BEGIN;
SET LOCAL search_path = public;

-- PRD 02 deny-by-default hardening.
-- Supabase grants TRUNCATE/TRIGGER/REFERENCES on new public tables to anon and authenticated by default.
-- Every migration already revokes these per table; this removes the default for future objects and closes
-- _prisma_migrations, which Prisma creates before the first migration runs.

DO $migrations$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    ALTER TABLE public._prisma_migrations ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public._prisma_migrations FROM PUBLIC, anon, authenticated;
  END IF;
END
$migrations$;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;
-- PostgreSQL grants EXECUTE to PUBLIC globally; a per-schema rule cannot remove a global default.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Admin login attempts share the admin_rate_hit counters (per email and per client address).
-- Nothing else changes: catalog views and the own-profile read policy remain the only client grants.

COMMIT;
