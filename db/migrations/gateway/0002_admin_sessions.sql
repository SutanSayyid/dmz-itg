-- Admin sessions and in-flight OIDC logins (US-01, threat T2/T4).
-- Stored in Postgres, not memory, so they work across serverless instances (ADR-0007).
-- Cookie values are never stored: only SHA-256 of them, so a database leak
-- cannot be used to hijack a session.

CREATE TABLE admin_sessions (
  id_hash      bytea PRIMARY KEY CHECK (octet_length(id_hash) = 32),
  user_sub     text NOT NULL,
  username     text NOT NULL,
  email        text,
  roles        text[] NOT NULL CHECK (cardinality(roles) >= 1 AND roles <@ ARRAY['admin', 'viewer']::text[]),
  csrf_token   text NOT NULL CHECK (length(csrf_token) >= 32),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  ip           inet,
  CHECK (expires_at > created_at)
);
CREATE INDEX admin_sessions_expires_at_idx ON admin_sessions (expires_at);

CREATE TABLE oidc_login_states (
  id_hash       bytea PRIMARY KEY CHECK (octet_length(id_hash) = 32),
  state         text NOT NULL,
  nonce         text NOT NULL,
  code_verifier text NOT NULL,
  return_to     text NOT NULL DEFAULT '/' CHECK (return_to ~ '^/([^/\\]|$)'),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);
CREATE INDEX oidc_login_states_expires_at_idx ON oidc_login_states (expires_at);

REVOKE ALL ON admin_sessions, oidc_login_states FROM PUBLIC;
-- Only the admin plane touches these. igw_data and igw_puller get nothing.
GRANT SELECT, INSERT, UPDATE, DELETE ON admin_sessions, oidc_login_states TO igw_admin;
