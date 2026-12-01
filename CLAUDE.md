@docs/standards/ORG_STANDARDS.md

# Integration Gateway (middle platform)

## What this is
The only door between cloud products and on-prem data. It issues and manages API keys per product, serves approved curated datasets through a versioned read API, and pulls product data into the on-prem landing zone. Full detail: @docs/PRD.md and @docs/DESIGN.md

## Status
MVP, local only. Business owner: <name>. Builder: <name>. Backup builder: <name>.

## Security-critical system: extra rules (these override convenience)
- Treat every change as security-relevant. For any change touching auth, keys, scopes, audit or the data API, state the threat it affects and add or update a test in tests/security/.
- Never log, print, return or store a raw API key except the single "show once" response at creation/rotation. Store only the hash (see ADR-0004).
- Never write string-concatenated SQL. Use the query builder or parameterised queries only. Datasets come from an allowlist in config, never from user input.
- Deny by default: a request with no key, an unknown key, an expired/revoked key or a missing scope is rejected. Never add a bypass "for testing".
- The admin app and the data API are separate apps on separate ports (ADR-0002). Never add admin routes to the data API, and never expose the admin app on the data port.
- Redact the Authorization and X-API-Key headers in all logs and error messages.
- Do not weaken security headers, rate limits, CORS or cookie settings to make something work. Stop and ask instead.
- Never read or print the contents of .env. Use .env.example for names only.
- Do not add a new dependency without saying why, checking it is actively maintained, and noting it in HANDOFF.md.

## How to run
- Needs: Node.js 22 LTS (see .nvmrc), Docker, Git.
- First time: `npm install` then `npm run setup:env` (creates .env with random secrets; never overwrites). Existing .env missing new variables: `npm run setup:env -- --add-missing`
- Start infrastructure: `npm run infra:up` (3 Postgres + Keycloak, ports bound to 127.0.0.1). Stop: `npm run infra:down`. After editing infra/keycloak/igw-realm.json, recreate the keycloak container (see the compose file).
- Database: `npm run db:migrate -- all`, `npm run db:migrate -- test`, `npm run db:seed`, then `npm run db:app-users` (creates the igw_admin_app login admin-api connects as)
- Databases: Neon by default when `DATABASE_URL`/`DATABASE_URL_UNPOOLED` are in .env (from `neon env pull`); force Docker with `IGW_DB_SOURCE=local`. Resolution lives in packages/core/src/db/config.ts: always use `databaseUrl()` + `pgConfig()`, never raw env URLs. Direct URL for migrations/tests, pooled for app traffic. See docs/NEON_SETUP.md and docs/adr/0007.
- Tests: `npm test` (needs Keycloak running; test DB name must end in `_test`). Security tests only: `npm run test:security`
- Build: `npm run build` (type-checks node + web code, then bundles admin-web). Lint and type check: `npm run lint && npm run typecheck`
- Apps: `npm run dev` starts admin-api, admin-web, data-api and the puller worker. Puller alone: `npm run puller` (or `npm run puller:once`). Try the data API: `IGW_API_KEY=... scripts/try-api.sh sales_summary`.
- Vercel: one project, services `web` (`/`), `api` (`/api/*`), `data` (`/v1/*`) and internal `puller` (binding from `api`), see vercel.json and docs/VERCEL.md. Cloud login: Neon Auth (ADR-0010). Neon setup from a machine without port 5432: `npm run neon:setup`. Design preview build (sample data, no backend): `npm run build:preview` locally, or `VITE_DEMO=1` on Vercel (ADR-0009). UI follows docs/standards/GLOBAL-DESIGN.md; components live in apps/admin-web/src/components/ui.
- Admin UI: http://localhost:5173 (admin-api is reached through it at /api, ADR-0008; it listens on 127.0.0.1:8001)   Data API: http://localhost:8000 (Phase 3)   Keycloak: http://localhost:8080 (realm `igw`; test users admin1/viewer1/nobody1, passwords `<user>-test-pw`)
- Migrations: plain SQL in db/migrations/<db>/NNNN_name.sql, forward-only, never edit an applied file (the runner refuses).

## Folder map (target)
- apps/admin-web: React admin UI
- apps/admin-api: internal API for the UI (OIDC session, clients, keys, audit view)
- apps/data-api: public-facing read API (API key auth, scopes, rate limit)
- apps/puller: scheduled job that pulls product DB tables into landing
- packages/core: shared code (key hashing, scopes, audit writer, db access)
- db/migrations/{gateway,landing,product_a}: schema migrations; db/seed: synthetic data
- infra/docker-compose.yml: local Postgres x3, Keycloak (realm in infra/keycloak)
- scripts/: setup-env, db-migrate, db-seed
- tests/: unit and integration tests; tests/security/: one test per item in docs/SECURITY_TESTS.md

## Working style for this repo
- Follow docs/BUILD_PLAN.md one phase at a time. Do not start the next phase until the current phase's tests pass and the user confirms.
- Before coding, restate the phase goal and list the files you will change.
- Explain what you did in plain language: the user is not a professional developer.
- End every session by rewriting HANDOFF.md using its template.
