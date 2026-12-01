# Handoff   2026-12-01   by builder (+ Claude)

## Goal of this session
Phase 0 of docs/BUILD_PLAN.md (skeleton and local infrastructure), made ready for Neon as the test database and Vercel later.

## Done
- Monorepo: npm workspaces (apps/admin-web, admin-api, data-api, puller as placeholders; packages/core), TypeScript strict, ESLint (type-aware), Vitest.
- infra/docker-compose.yml: gateway, landing, product_a Postgres 16 and Keycloak 26.4, all bound to 127.0.0.1, passwords from .env.
- Keycloak realm `igw` (infra/keycloak/igw-realm.json): confidential client `igw-admin-api` with PKCE S256, groups claim mapper, users admin1 (igw-admins), viewer1 (igw-viewers), nobody1 (no group).
- db/migrations/gateway/0001_init.sql: all DESIGN section 4 tables, append-only audit trigger (UPDATE, DELETE and TRUNCATE), NOLOGIN roles igw_admin / igw_data / igw_puller with least-privilege grants.
- db/migrations/product_a + db/seed/product_a.sql: synthetic orders (500 rows) and a non-contracted internal_notes table for S25 later.
- Own migration runner (packages/core/src/db/migrate.ts): plain SQL files, checksum check, refuses edited or missing applied files.
- scripts: setup-env (random secrets, never overwrites .env, prints nothing secret), db-migrate, db-seed.
- Tests (29 passing): S18 audit append-only for every role, S23 DB half (igw_data cannot change products/scopes/keys, cannot read connectors or audit), S2 schema half (no column can hold a full key; 90-day max expiry enforced by the DB), migration runner behaviour.
- docs/NEON_SETUP.md, docs/adr/0007 (Vercel + Neon, Proposed).

## Not done / in progress
- .env.example could not be updated: the repo's `.claude/settings.json` rule `Read(./.env.*)` also covers `.env.example`. It is missing these names: GATEWAY_DB_PASSWORD, LANDING_DB_PASSWORD, PRODUCT_A_DB_PASSWORD, KEYCLOAK_ADMIN_PASSWORD, TEST_GATEWAY_DB_URL. Either add them by hand or narrow the deny rule to `Read(./.env)` and `Read(./.env.local)` and similar.
- Neon not tested against a real Neon project (no access from the build sandbox). Tested instead on a fresh Postgres 17 as a non-superuser with CREATEROLE/CREATEDB, which mimics Neon's owner role: migrations and all tests passed. Needs verification on real Neon.
- No CI yet (Phase 5).

## Decisions made (and why)
- Plain SQL migrations + ~100-line runner instead of a migration library: IT can read exactly what runs; no new dependency.
- New dependencies: `pg` (Postgres driver, the standard one, actively maintained: last release Sept 2026), `tsx` (run TypeScript scripts), plus typescript, eslint, typescript-eslint, vitest. TypeScript pinned to 6.0.3, not 7.x, because typescript-eslint supports only <6.1.
- `neon init` (Neon CLI 9.11.0) linked project ancient-haze-86663028 / branch production (`.neon`, gitignored), wrote `neon.ts`, and added `@neon/config` 1.14.11 (types for neon.ts) and `@neon/env` 2.1.14 (typed env loading). Both are published by Neon (repo neondatabase/neon-pkgs) and were updated this week. Pinned to exact versions.
- igw_data and igw_puller can SELECT products (rate limit and disabled check). DESIGN 8 updated to match. Please confirm.
- Tests run only against a database whose name ends in `_test` (gateway_test), so they can never touch a real DB.
- Keycloak image from Docker Hub (`keycloak/keycloak`) instead of quay.io: the build sandbox's proxy blocks quay.io; both are published by Keycloak.
- A personal cloud environment `dmz-itg` was created for this repo (setup script: `npm ci`; unproven until a fresh session starts on it).
- ADR-0007 (Proposed): Vercel + Neon as a cloud test env, with sessions and rate limits in Postgres, two Vercel projects (admin, data).

## Broken or risky right now
- Keycloak's token for a user with no groups has NO `groups` claim at all (verified). Phase 1 must treat "missing claim" as no access, not crash or default to anything.
- api_keys CHECK allows at most 90 days from created_at. Phase 2 rotation must set the old key's expiry to min(current expiry, now + grace), or the DB will reject it.
- The local `gateway` DB has one demo audit row (actor `phase0-demo`) that cannot be deleted, by design. `npm run infra:down` then `docker volume rm igw_gateway-data` resets it.

## Next steps (in order)
1. You: run the "Test it yourself" checks for Phase 0 (commands below).
2. You: create the Neon project per docs/NEON_SETUP.md and run the migrations and tests against it. (Claude could not do it: this session cannot be given a Neon API key, and GitHub push is also blocked until the Claude GitHub App has access to the repo.)
3. Cloud IdP: decided to ship early on plain Vercel and choose the IdP later (ADR-0007). Data API can go to Vercel first; admin app only behind Vercel Deployment Protection with OIDC still on, never with login bypassed.
4. Phase 1 prompt from docs/BUILD_PLAN.md (plus: sessions stored in Postgres, per ADR-0007).

## Commands to verify the current state
```bash
npm install
```
```bash
npm run setup:env
```
```bash
npm run infra:up
```
```bash
npm run db:migrate -- all && npm run db:migrate -- test && npm run db:seed
```
```bash
npm test && npm run lint && npm run typecheck
```
```bash
docker compose --env-file .env -f infra/docker-compose.yml exec gateway-db psql -U igw_owner -d gateway -c "UPDATE audit_events SET actor_id = 'x'"
```
The last command must fail with "audit_events is append-only".

## Questions for a human
- Confirm: is IT's on-prem Postgres only the landing zone for data pulled from cloud DBs?
- Which company identity provider will production use (Entra ID, Okta, other)? And for the Vercel test env?
- Are Vercel and Neon on the approved hosting/database list, under company-owned accounts? (ADR-0007)
- Who in IT owns DMZ placement and the penetration test?
