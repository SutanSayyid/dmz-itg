# Handoff   2026-12-01   by builder (+ Claude)

## Goal of this session
Phase 0 (skeleton, local infra, gateway schema), then connect the project to Neon as the database.

## Done
- Phase 0: npm workspaces, TypeScript strict, ESLint, Vitest; docker compose (3x Postgres + Keycloak realm with admin1/viewer1/nobody1); gateway schema with append-only audit log and NOLOGIN roles igw_admin/igw_data/igw_puller; product_a synthetic seed; plain-SQL migration runner with checksum protection.
- Neon: `neon init` linked project `ancient-haze-86663028` (aws-ap-southeast-1, Postgres 18), branch `production`; `neon deploy` applied neon.ts (Postgres only) and pulled DATABASE_URL / DATABASE_URL_UNPOOLED into .env. Created databases gateway, gateway_test, landing, product_a.
- Wiring: packages/core/src/db/config.ts. `databaseUrl(name, 'direct'|'pooled')` derives each database from Neon's URLs (or the explicit docker URLs with IGW_DB_SOURCE=local). `pgConfig()` pins sslmode=verify-full and enables channel binding (pg ignores the URL parameter). Migrate, seed and tests use it.
- `npm run build` added (type-checks everything; there is no app to bundle until Phase 1).
- Tests: 38 passing (29 DB/security + 9 config unit tests) on Docker Postgres 16 and on Postgres 18 as a non-superuser owner (the Neon setup).
- Neon verified over HTTPS from the build sandbox: all four databases answer through the new wiring as neondb_owner on Postgres 18.7.

## Not done / in progress
- **Migrations and tests have NOT been run on Neon yet.** The build sandbox cannot open TCP connections to Postgres (its proxy carries HTTPS only), and Neon's HTTPS endpoint cannot run multi-statement migrations. The Neon databases are empty. Run the commands below from your laptop.
- .env.example still lacks the new names (blocked by the repo's `Read(./.env.*)` deny rule): GATEWAY_DB_PASSWORD, LANDING_DB_PASSWORD, PRODUCT_A_DB_PASSWORD, KEYCLOAK_ADMIN_PASSWORD, TEST_GATEWAY_DB_URL, DATABASE_URL, DATABASE_URL_UNPOOLED, IGW_DB_SOURCE.
- No CI yet (Phase 5). A GitHub Actions job against a Neon branch would make Neon runs automatic.

## Decisions made (and why)
- Driver: keep `pg`. Neon's agent skill recommends node-postgres on Vercel (Fluid compute + attachDatabasePool); `@neondatabase/serverless` is for edge runtimes we do not use.
- Direct URL for migrations/tests, pooled for app traffic; the code never falls back from direct to pooled.
- Four databases on one Neon branch, derived from one URL, instead of four separately configured URLs: matches what `neon env pull` and the Neon-Vercel integration provide.
- New dependencies: `@neon/config` 1.14.11 (types for neon.ts) and `@neon/env` 2.1.14, both added by `neon init`, published by Neon (neondatabase/neon-pkgs), updated this week, pinned exactly. `@neon/env` is not used by our code yet; remove it if Phase 1 does not need it. Earlier: pg, tsx, typescript 6.0.3 (typescript-eslint supports <6.1), eslint, typescript-eslint, vitest.
- igw_data and igw_puller can SELECT products (rate limit, disabled check). DESIGN 8 updated. Please confirm.
- Cloud IdP: ship early on plain Vercel, choose the IdP later (ADR-0007). Admin app never deployed with login bypassed.
- Keycloak image from Docker Hub (the sandbox proxy blocks quay.io).
- Cloud environment `dmz-itg` for this repo: allowed hosts console.neon.tech, oauth2.neon.tech and the Neon endpoint host; a Neon API key is stored there as a network secret; setup script `npm ci` (unproven until a fresh session starts on it).

## Broken or risky right now
- Neon branch is named `production` and holds our tables once migrated. It is still a test environment: synthetic data only.
- Keycloak's token for a user with no groups has NO `groups` claim. Phase 1 must treat a missing claim as no access.
- api_keys CHECK allows at most 90 days from created_at; Phase 2 rotation must set old-key expiry to min(current expiry, now + grace).
- With Neon URLs in .env, `npm test` targets Neon by default. Use `IGW_DB_SOURCE=local npm test` for the Docker databases.

## Next steps (in order)
1. You, on your laptop: run the Neon commands below and confirm 38 tests pass.
2. You: confirm Phase 0 (and the igw_data products grant).
3. Phase 1 (admin login) from docs/BUILD_PLAN.md, with sessions stored in Postgres and the pooled URL + attachDatabasePool for Vercel.

## Commands to verify the current state
Against Neon (laptop; needs `neon login` and `neon env pull` once):
```bash
npm run db:migrate -- all && npm run db:migrate -- test && npm run db:seed
```
```bash
npm test
```
Against Docker:
```bash
npm run infra:up
```
```bash
IGW_DB_SOURCE=local npm run db:migrate -- all && IGW_DB_SOURCE=local npm run db:migrate -- test && IGW_DB_SOURCE=local npm run db:seed
```
```bash
IGW_DB_SOURCE=local npm test
```
```bash
npm run lint && npm run build
```

## Questions for a human
- Confirm: is IT's on-prem Postgres only the landing zone for data pulled from cloud DBs?
- Which identity provider will production use, and which for the Vercel test env?
- Are Vercel and Neon on the approved list, under company-owned accounts? (ADR-0007)
- Who in IT owns DMZ placement and the penetration test?
