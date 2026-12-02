# Design: Integration Gateway   Status: Draft   Approved by: <EA name, date>

## 1. Summary
Four small apps share one code base and one gateway database:
- **admin-web** (React) and **admin-api** (Fastify): internal only. Admins log in with company SSO (OIDC) to manage products, keys, scopes, connectors and view the audit log.
- **data-api** (Fastify): the only part that would face the DMZ. Product apps call it with an API key to read curated datasets.
- **puller** (Node worker): runs on the on-prem side and pulls contracted tables from product databases into the landing database. Connections always start from on-prem (ADR-0005).
Requirements: docs/PRD.md. Decisions: docs/adr/.

## 2. Architecture

    [Product app (cloud)] --HTTPS + API key--> [WAF / reverse proxy (IT)] --> [data-api]  (DMZ)
                                                                                  |
                                                       read-only: keys, scopes, curated replica
                                                                                  |
    [Admin browser] --internal network--> [admin-web] --> [admin-api] --> [gateway DB]  (internal)
                                                                  |
    [puller] (on-prem) --outbound, read-only user--> [Product DB (cloud)]
        |
        +--> [landing DB (IT on-prem Postgres)]

Local MVP: all of the above run on one laptop via docker compose (gateway DB, landing DB, simulated product_a_db, Keycloak) plus `npm run dev` for the four apps.

Stack: Node.js LTS, TypeScript (strict), Fastify, Zod (validation), Kysely or Drizzle (typed SQL, no string SQL), PostgreSQL 16+, React + Vite, openid-client (OIDC), Vitest. Exact versions pinned in package.json at build time (verify current LTS).

## 3. Screens and UX

Design principles: calm, plain, table-first. No secret is ever shown twice. Destructive actions need typed confirmation. Viewers see the same screens with no action buttons. Every empty state tells the user the next step.

| Screen | Who | Main actions | PRD |
|---|---|---|---|
| Login (redirect to IdP) | All | Sign in; "No access" page if not in a group | US-01 |
| Overview | All | Data API status, 401/403/429 counts (24h), keys expiring in 14 days, last puller runs | US-11, US-12 |
| Products list | All | Search; "Register product" (admin) | US-02 |
| Product detail: Keys tab | All | Generate key, rotate, revoke (admin); table of prefix, label, status, created, expires, last used | US-03, 05, 06 |
| Product detail: Scopes tab | All | Checkbox list of datasets from allowlist; Save (admin) | US-04 |
| Product detail: Connector tab | All | Connection form (password field write-only), tables, schedule, Run now, run history | US-10 |
| Product detail: Activity tab | All | Audit events filtered to this product | US-09 |
| Audit log | All | Filters (product, actor, action, date), CSV export | US-09 |

Key flows:
- **Generate key:** button -> dialog (label, expiry) -> Create -> "Copy this key now. You will not see it again." modal showing the full key in a monospace box, a Copy button, and a checkbox "I have stored this key safely" that must be ticked before Close is enabled. Closing clears it from memory/state.
- **Rotate:** button -> dialog explaining both keys work during the grace period -> choose grace period -> show-once modal for new key -> old key row shows "Expires in 24h".
- **Revoke:** red button -> dialog with reason (required) and "Type the key prefix to confirm" -> Revoke -> row shows "Revoked" with who and when.

## 4. Data model (gateway DB)

| Table | Purpose | Key columns | Sensitive? |
|---|---|---|---|
| products | Registered products | id (uuid), name (unique), owner_email, environment, description, rate_limit_per_min, created_by, created_at, disabled_at | Low |
| api_keys | Key metadata + hash | id (uuid), product_id, key_id (public, unique, indexed), prefix, key_hash (bytea), label, status (active/rotating/revoked/expired), expires_at, created_by, created_at, last_used_at, revoked_by, revoked_at, revoke_reason | High (hash) |
| product_scopes | Which datasets a product may read | product_id, scope, granted_by, granted_at | Medium |
| datasets | Allowlist of readable datasets: curated (seeded by migration) or published by an admin (ADR-0012) | name, source_view, columns (json), description, kind, source_landing_table, column_kinds, created_by, created_at | Low |
| landing_tables | What the puller last loaded into landing (catalog for publishing, ADR-0012) | landing_table, product_id, connector_id, source_table, columns (json), row_count, run_id, loaded_at | Low |
| published.rows | Rows of published datasets, refreshed after each pull (ADR-0012) | dataset, row_id, data (jsonb) | As the source |
| data.<product>__<table> | Queryable copy of each pulled table, refreshed after each pull (ADR-0014) | the source's columns and types | As the source |
| saved_queries | Saved SQL queries, one API key set each (ADR-0014) | code, name, description, sql_text, params (json), columns (json), product_id (query client), created_by, updated_by | Medium |
| connectors | Pull sources: PostgreSQL databases or Google Sheets (ADR-0013) | id, product_id, kind, host, port, database, username, password_encrypted (bytea), spreadsheet_id, sheet_tabs, tables (json), schedule_minutes, enabled, hook_key_id, hook_hash (HMAC), change_pending | High |
| connector_runs | Puller history | id, connector_id, started_at, finished_at, status, rows_copied, error_message (sanitised) | Low |
| audit_events | Append-only audit log | id, at, actor_type (admin/key/system), actor_id, action, target_type, target_id, ip, details (json, no secrets) | Medium |
| admin_sessions | Server-side admin sessions (ADR-0007) | id_hash (SHA-256 of cookie value), user_sub, username, email, roles, csrf_token, created_at, last_seen_at, expires_at, ip | High |
| oidc_login_states | In-flight logins, single use, 10 min | id_hash, state, nonce, code_verifier, return_to, expires_at | Medium |

Landing DB: one table per contracted product table, named `<product>__<table>`, plus `_loaded_at` and `_run_id` columns.
Curated (MVP): a seeded synthetic view `curated.sales_summary` in the gateway DB standing in for the on-prem curated zone.

## 5. API

### data-api (port 8000, DMZ-facing)
| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | /v1/health | none | Returns `{status:"ok"}` only; no version or internals |
| GET | /v1/datasets | key | Lists datasets this key's product is scoped for |
| GET | /v1/datasets/{name}?page_size=&cursor= | key + scope | Keyset pagination, page_size 1-500, columns from allowlist only. Filters `f.<col>=a,b`, `f.<col>.gte/lte=` (ADR-0011) |
| GET | /v1/queries/{code}?<param>=&$top=&$skip= | key + read:query.<code> | Saved query (ADR-0014): parameter values only (typed bind parameters), read-only as igw_query, 10 s limit, $top max 1000, next link |
| POST | /v1/hooks/sheet-change | hook token | Change signal from a Google Sheet (ADR-0013): queues one pull, returns no data; 401 for any token problem |
| GET | /v1/datasets/{name}?group_by=&sum=&avg=&min=&max=&count=1&order_by=&limit= | key + scope | Grouped mode (ADR-0011): one response, at most 1,000 groups; columns from the allowlist only, values as bind parameters |

Errors are uniform JSON `{error: {code, message, request_id}}`; no stack traces. 401 for any key problem (missing, malformed, unknown, expired, revoked: same message, so an attacker cannot tell which). 403 for missing scope. 429 with Retry-After.

### admin-api (port 8001, internal only; served on the admin UI's origin under `/api`, ADR-0008)
All paths below are prefixed with `/api`. `/health`; `/auth/login`, `/auth/callback`, `/auth/logout` (POST), `/auth/sso-logout`, `/me`;
`/products` (GET, POST), `/products/{id}` (GET, PATCH);
`/products/{id}/keys` (GET, POST), `/keys/{id}/rotate` (POST), `/keys/{id}/revoke` (POST);
`/products/{id}/scopes` (GET, PUT);
`/products/{id}/connector` (GET, PUT), `/connectors/{id}/run` (POST), `/connectors/{id}/runs` (GET);
`/datasets` (GET); `/audit` (GET, `product_id`, `limit`), `/audit.csv` (GET, Phase 5); `/overview` (GET);
`/explore/datasets` (GET), `/explore/query` (POST, viewer+), `/explore/sql` (POST, admin only) (Phase 6, ADR-0011);
`/landing-tables` (GET), `/datasets` (POST, publish), `/datasets/{name}/unpublish` (POST) (Phase 6b, ADR-0012);
`/connectors/{id}/change-hook` (POST), `/connectors/{id}/change-hook/revoke` (POST), `/google/service-account` (GET) (Phase 6c, ADR-0013);
`/query-tables` (GET), `/queries` (GET, POST), `/queries/{code}` (GET, PUT), `/queries/run` (POST), `/queries/{code}/access` (POST) (Phase 7, ADR-0014).
All state-changing calls require role `admin` and a valid CSRF token.

## 6. API key design (ADR-0004)
- Format: `igw_<env>_<keyId>_<secret>` where env is `dev` or `prod`, keyId is 12 random base62 characters, secret is 32 random bytes (crypto.randomBytes) in base62. Example shape only: `igw_dev_AbC123xYz789_<43 chars>`.
- The prefix `igw_<env>_<keyId>` is safe to display and log. The fixed `igw_` start lets secret scanners (e.g. GitHub secret scanning custom patterns) detect leaks.
- Stored: `key_hash = HMAC-SHA256(API_KEY_PEPPER, full_key)`. The pepper lives in the secret store, not the database, so a database leak alone cannot be used to test guesses.
- Verify: parse keyId -> load row by key_id -> recompute HMAC -> constant-time compare (crypto.timingSafeEqual) -> check status and expires_at -> load scopes. No cache in MVP, so revocation is immediate.
- Why HMAC and not bcrypt/argon2: keys are 256-bit random, so they cannot be brute-forced; a slow hash would only add latency to every request [High confidence: standard practice for high-entropy API tokens].

## 7. Threat model (STRIDE, MVP scope)

| # | Threat | Example | Control | Test (SECURITY_TESTS.md) |
|---|---|---|---|---|
| T1 | Spoofing: stolen API key | Key pasted in a repo or chat | Show-once, hashed storage, 90-day expiry, rotate/revoke, `igw_` prefix for scanners, audit of last_used and IP | S1-S6 |
| T2 | Spoofing: admin account takeover | Phished admin password | SSO only, MFA enforced at IdP, short sessions, admin app not on internet | S10-S14 |
| T3 | Tampering: SQL injection via dataset/params | `?cursor=' OR 1=1` | Dataset allowlist, typed query builder, Zod validation, no string SQL | S15-S16 |
| T4 | Tampering: CSRF on admin actions | Malicious page triggers revoke | SameSite=Strict cookie + CSRF token + Origin check | S13 |
| T5 | Repudiation: "I didn't revoke that" | Disputed admin change | Append-only audit log with actor from OIDC claims; DB trigger blocks UPDATE/DELETE | S17-S18 |
| T6 | Information disclosure: over-broad reads | Product reads another product's data | Deny-by-default scopes per product, column allowlist, page_size cap | S7-S9 |
| T7 | Information disclosure: secrets in logs/errors | Authorization header in error log | Header redaction, generic errors, no stack traces, connector passwords encrypted and write-only | S19-S21 |
| T8 | Denial of service | Key hammers the API | Per-key rate limit, body size limit, request timeouts, WAF in prod | S22 |
| T9 | Elevation: viewer performs admin action | Viewer calls POST /keys directly | Role check on server for every route, not just hidden buttons | S12 |
| T10 | Elevation: data-api compromise reaches admin data | RCE in data-api | Separate app and DB role: data-api can only SELECT keys/scopes/curated and INSERT audit | S23 |
| T11 | Supply chain | Malicious npm package | Lockfile, `npm audit` in CI, minimal dependencies, Dependabot | S24 |
| T12 | Puller misuse | Connector writes to product DB or pulls extra tables | Read-only DB user required, table list from contract, outbound only | S25 |

## 8. Security controls (summary)
- **Network (prod, owned by IT):** data-api behind WAF/reverse proxy in DMZ with TLS 1.2+; admin apps and gateway DB on internal network only; puller on-prem with outbound-only rules to approved product DB hosts.
- **Database roles:** `igw_admin` (admin-api), `igw_data` (data-api: SELECT on api_keys, product_scopes, datasets, products (for rate limit and disabled check), curated.*; INSERT on audit_events; UPDATE only api_keys.last_used_at; no access to connectors or reading audit_events), `igw_puller` (SELECT connectors, products; INSERT/UPDATE connector_runs; INSERT audit_events; write landing DB), `igw_explorer` (admin Explore, SQL console and query editor: SELECT on curated.* and data.*, ADR-0011/0014), `igw_query` (saved queries called with API keys: SELECT on curated.* and data.* only, ADR-0014). The five are NOLOGIN group roles created by migration; each environment creates its own LOGIN user per app as a member of exactly one of them, so no password is in the repo. No app uses a superuser.
- **Audit integrity:** trigger raising an error on UPDATE/DELETE of audit_events; no role except the DB owner may alter it; prod: ship audit to IT's log platform.
- **HTTP:** helmet security headers (CSP `default-src 'self'`, frame-ancestors none, HSTS in prod), no CORS anywhere: admin-api is same-origin with admin-web (ADR-0008) and state-changing calls require Origin = ADMIN_ALLOWED_ORIGIN plus a CSRF token; data-api is server-to-server, 1 MB body limit, 10 s timeout.
- **Secrets:** .env locally, secret store in prod; pepper and encryption key rotated yearly or on suspicion (procedure in RUNBOOK).
- **Connector credentials:** AES-256-GCM with CONNECTOR_ENCRYPTION_KEY; never returned by any API (UI shows "Password set").
- **Rate limiting:** in-memory token bucket per key in MVP (single instance). Prod with more than one instance needs a shared store (Redis or Postgres): ADR required.

## 9. Environments
| Env | Where | Database | Who can deploy |
|---|---|---|---|
| local | Builder laptop, docker compose | Local Postgres containers | Builder |
| pilot | To agree with IT (DMZ + internal) | IT Postgres | IT + builder, via pipeline |

## 10. Operations
- Backups: gateway DB daily + PITR (IT); landing per IT policy.
- Monitoring: /v1/health uptime check; alert on puller failure, spike in 401/429.
- Known limits (MVP): single instance, in-memory rate limit, synthetic curated data, no SAP.

## 11. Assumptions and open questions
- IT on-prem Postgres is the landing zone only (unconfirmed). MVP simulates it.
- Curated zone will be reachable read-only from data-api via a replica or copied views in the DMZ (to agree with IT).
- Production IdP and group names unknown; Keycloak simulates them.
