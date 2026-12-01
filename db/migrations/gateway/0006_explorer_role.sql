-- Phase 6: the admin Explore screen (structured queries and raw SQL) runs as
-- its own role that can read curated data and nothing else: no keys, scopes,
-- sessions, connectors or audit. Raw SQL runs under a separate LOGIN
-- (igw_explorer_app) that is a member of this role only, so no statement can
-- switch to a more privileged role.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'igw_explorer') THEN
    CREATE ROLE igw_explorer NOLOGIN;
  END IF;
END
$$;
GRANT igw_explorer TO CURRENT_USER;

GRANT USAGE ON SCHEMA curated TO igw_explorer;
GRANT SELECT ON ALL TABLES IN SCHEMA curated TO igw_explorer;
ALTER DEFAULT PRIVILEGES IN SCHEMA curated GRANT SELECT ON TABLES TO igw_explorer;
