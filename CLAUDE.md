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

## How to run (fill in once Phase 0 is done)
- Start everything: `docker compose up -d` then `npm run dev`
- Tests: `npm test`   Security tests only: `npm run test:security`
- Lint and type check: `npm run lint && npm run typecheck`
- Admin UI: http://localhost:5173   Admin API: http://localhost:8001   Data API: http://localhost:8000   Keycloak: http://localhost:8080

## Folder map (target)
- apps/admin-web: React admin UI
- apps/admin-api: internal API for the UI (OIDC session, clients, keys, audit view)
- apps/data-api: public-facing read API (API key auth, scopes, rate limit)
- apps/puller: scheduled job that pulls product DB tables into landing
- packages/core: shared code (key hashing, scopes, audit writer, db access)
- db/migrations: schema migrations
- infra/docker-compose.yml: local Postgres x3, Keycloak
- tests/: unit and integration tests; tests/security/: one test per item in docs/SECURITY_TESTS.md

## Working style for this repo
- Follow docs/BUILD_PLAN.md one phase at a time. Do not start the next phase until the current phase's tests pass and the user confirms.
- Before coding, restate the phase goal and list the files you will change.
- Explain what you did in plain language: the user is not a professional developer.
- End every session by rewriting HANDOFF.md using its template.
