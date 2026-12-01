-- Gateway DB: initial schema (DESIGN.md section 4 and 8).
-- Static SQL only. Runs inside one transaction (see packages/core/src/db/migrate.ts).

-- ---------------------------------------------------------------------------
-- Roles (DESIGN 8). NOLOGIN group roles: apps get their own LOGIN users that
-- are members of exactly one of these (created per environment, never here,
-- so no password is ever committed).
-- Roles are cluster-wide in Postgres, so create them only if missing.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'igw_admin') THEN
    CREATE ROLE igw_admin NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'igw_data') THEN
    CREATE ROLE igw_data NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'igw_puller') THEN
    CREATE ROLE igw_puller NOLOGIN;
  END IF;
END
$$;

-- The migration owner must be able to SET ROLE to test grants (S18, S23).
-- On Postgres 16+ (and Neon), creating a role does not make you a member of it.
GRANT igw_admin, igw_data, igw_puller TO CURRENT_USER;

-- No implicit access for anyone else.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO igw_admin, igw_data, igw_puller;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
CREATE TABLE products (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 100),
  owner_email        text NOT NULL CHECK (length(owner_email) BETWEEN 3 AND 320),
  environment        text NOT NULL CHECK (environment IN ('dev', 'prod')),
  description        text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  rate_limit_per_min integer NOT NULL DEFAULT 60 CHECK (rate_limit_per_min BETWEEN 1 AND 10000),
  created_by         text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  disabled_at        timestamptz
);

CREATE TABLE api_keys (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id    uuid NOT NULL REFERENCES products (id),
  -- Public 12-char base62 id embedded in the key (ADR-0004). Used to find the row.
  key_id        text NOT NULL UNIQUE CHECK (key_id ~ '^[A-Za-z0-9]{12}$'),
  -- igw_<env>_<keyId>: safe to display and log.
  prefix        text NOT NULL UNIQUE CHECK (prefix ~ '^igw_(dev|prod)_[A-Za-z0-9]{12}$'),
  -- HMAC-SHA256(pepper, full key) = 32 bytes. The full key is never stored.
  key_hash      bytea NOT NULL CHECK (octet_length(key_hash) = 32),
  label         text NOT NULL DEFAULT '' CHECK (length(label) <= 100),
  status        text NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'rotating', 'revoked', 'expired')),
  expires_at    timestamptz NOT NULL,
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  revoked_by    text,
  revoked_at    timestamptz,
  revoke_reason text CHECK (length(revoke_reason) <= 500),
  CHECK (expires_at > created_at),
  CHECK (expires_at <= created_at + interval '90 days'),
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL AND revoked_by IS NOT NULL))
);
CREATE INDEX api_keys_product_id_idx ON api_keys (product_id);

CREATE TABLE datasets (
  name        text PRIMARY KEY CHECK (name ~ '^[a-z][a-z0-9_]{0,62}$'),
  source_view text NOT NULL,
  columns     jsonb NOT NULL CHECK (jsonb_typeof(columns) = 'array'),
  description text NOT NULL DEFAULT ''
);

CREATE TABLE product_scopes (
  product_id uuid NOT NULL REFERENCES products (id),
  scope      text NOT NULL CHECK (scope ~ '^read:dataset\.[a-z][a-z0-9_]{0,62}$'),
  granted_by text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, scope)
);

CREATE TABLE connectors (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id         uuid NOT NULL UNIQUE REFERENCES products (id),
  host               text NOT NULL,
  port               integer NOT NULL CHECK (port BETWEEN 1 AND 65535),
  database           text NOT NULL,
  username           text NOT NULL,
  -- AES-256-GCM ciphertext (iv || tag || data). Never returned by any API.
  password_encrypted bytea NOT NULL,
  tables             jsonb NOT NULL CHECK (jsonb_typeof(tables) = 'array'),
  schedule_minutes   integer CHECK (schedule_minutes IS NULL OR schedule_minutes BETWEEN 5 AND 1440),
  enabled            boolean NOT NULL DEFAULT false,
  created_by         text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE connector_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connector_id  uuid NOT NULL REFERENCES connectors (id),
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  status        text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed')),
  rows_copied   bigint NOT NULL DEFAULT 0 CHECK (rows_copied >= 0),
  error_message text CHECK (length(error_message) <= 1000)
);
CREATE INDEX connector_runs_connector_id_started_at_idx ON connector_runs (connector_id, started_at DESC);

CREATE TABLE audit_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  actor_type  text NOT NULL CHECK (actor_type IN ('admin', 'key', 'system')),
  actor_id    text NOT NULL,
  action      text NOT NULL CHECK (action ~ '^[a-z_]+\.[a-z_]+$'),
  target_type text,
  target_id   text,
  ip          inet,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object')
);
CREATE INDEX audit_events_at_idx ON audit_events (at DESC);
CREATE INDEX audit_events_target_idx ON audit_events (target_type, target_id, at DESC);
CREATE INDEX audit_events_actor_idx ON audit_events (actor_id, at DESC);

-- ---------------------------------------------------------------------------
-- Audit log is append-only (T5, S18). The trigger blocks UPDATE/DELETE for
-- every role, including the table owner. Row triggers do not fire on
-- TRUNCATE, so a statement-level trigger blocks that too. Only someone who
-- can ALTER the table (the owner, i.e. a human running a migration) could
-- remove the triggers, and that is itself a reviewed migration.
-- ---------------------------------------------------------------------------
CREATE FUNCTION audit_events_block_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;

CREATE TRIGGER audit_events_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_block_change();

CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION audit_events_block_change();

-- ---------------------------------------------------------------------------
-- Grants (DESIGN 8). Least privilege; nothing gets DELETE except where an
-- admin action genuinely removes a row (scope removal).
-- ---------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION audit_events_block_change() FROM PUBLIC;

-- admin-api
GRANT SELECT, INSERT, UPDATE ON products, api_keys, connectors TO igw_admin;
GRANT SELECT, INSERT, DELETE ON product_scopes TO igw_admin;
GRANT SELECT ON datasets, connector_runs TO igw_admin;
GRANT SELECT, INSERT ON audit_events TO igw_admin;

-- data-api (DMZ-facing): read keys/scopes/datasets, touch last_used_at, write audit.
GRANT SELECT ON api_keys, product_scopes, datasets, products TO igw_data;
GRANT UPDATE (last_used_at) ON api_keys TO igw_data;
GRANT INSERT ON audit_events TO igw_data;

-- puller: read its connector config, record runs, write audit.
GRANT SELECT ON connectors, products TO igw_puller;
GRANT SELECT, INSERT, UPDATE ON connector_runs TO igw_puller;
GRANT INSERT ON audit_events TO igw_puller;
