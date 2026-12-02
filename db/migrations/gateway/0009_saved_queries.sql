-- Phase 7 (ADR-0014): saved SQL queries, one API key per query (like SAP
-- Business One Service Layer SQLQueries).
--
-- data.<landing_table>: every pulled table, all columns, typed like its source,
-- refreshed by the puller after each pull. These are what saved queries read.
-- saved_queries: an admin's saved SELECT with named :parameters. Each saved
-- query owns one "query client" product, so key issue/rotate/revoke, rate
-- limits and audit work exactly as for products; its only scope is
-- read:query.<code>. Callers send parameter VALUES only (bind parameters),
-- never SQL. Queries run as igw_query: SELECT on curated.* and data.* only,
-- in a read-only transaction with a time limit.

CREATE SCHEMA data;
REVOKE ALL ON SCHEMA data FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'igw_query') THEN
    CREATE ROLE igw_query NOLOGIN;
  END IF;
END
$$;
GRANT igw_query TO CURRENT_USER;

-- The puller creates and refreshes data.* tables and lets the query roles read them.
GRANT USAGE, CREATE ON SCHEMA data TO igw_puller;
GRANT USAGE ON SCHEMA data TO igw_explorer, igw_query;
GRANT USAGE ON SCHEMA curated TO igw_query;
GRANT SELECT ON ALL TABLES IN SCHEMA curated TO igw_query;
ALTER DEFAULT PRIVILEGES IN SCHEMA curated GRANT SELECT ON TABLES TO igw_query;

ALTER TABLE products
  ADD COLUMN purpose text NOT NULL DEFAULT 'app' CHECK (purpose IN ('app', 'query'));

CREATE TABLE saved_queries (
  code        text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{2,62}$'),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  sql_text    text NOT NULL CHECK (length(sql_text) BETWEEN 1 AND 10000),
  -- [{name, type}] in order of first use; types from the structured-query kinds
  params      jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(params) = 'array'),
  -- result columns when last saved, for documentation
  columns     jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(columns) = 'array'),
  product_id  uuid NOT NULL UNIQUE REFERENCES products (id),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON saved_queries TO igw_admin;
GRANT SELECT ON saved_queries TO igw_data;
GRANT UPDATE (purpose) ON products TO igw_admin;

-- Scopes may now name a saved query as well as an allowlisted dataset.
CREATE OR REPLACE FUNCTION product_scope_must_be_allowlisted() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM datasets WHERE 'read:dataset.' || name = NEW.scope)
     AND NOT EXISTS (SELECT 1 FROM saved_queries WHERE 'read:query.' || code = NEW.scope) THEN
    RAISE EXCEPTION 'scope % is not on the dataset allowlist or a saved query', NEW.scope USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
