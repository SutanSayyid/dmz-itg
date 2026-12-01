# Handoff   2026-12-01   by builder (+ Claude)

## Goal of this session
Finish the MVP end to end: Phase 3 (data API), Phase 4 (puller), cloud login (Neon Auth) and the cloud database, ready for Vercel.

## Done
- Phases 0-2, the UI redesign and Vercel services config: see git history.
- Phase 3 data API (apps/data-api, `/v1`): Bearer keys with one uniform 401, scopes (403), datasets from a code allowlist with fixed SQL, keyset pagination, page_size 1-500, allowlisted columns only, Postgres rate limit per key with Retry-After, audit of every call, own DB login. Tests S3/S4 (HTTP), S7-S9, S15-S16, S19-S20, S22, S26.
- Phase 4 puller: connector form (password write-only, AES-256-GCM bound to the connector), Run now and schedules, worker that copies only contracted tables read-only into landing `<product>__<table>`; refuses superuser/owner/writable users and unknown column types. Tests S21, S25 and more. UI "Data pull" tab.
- Local end to end (real browser, Keycloak, all apps): admin signs in, registers a product, grants a dataset, generates a key; data API returns rows (200), refuses an ungranted dataset (403) and no key (401); Run now pulls 500 rows into landing; revoking the key makes the next data API call 401; activity lists every step.
- Neon Auth enabled on the Neon project; verified it is a standard OIDC provider (PKCE S256, EdDSA ID tokens, email_verified). admin-api supports it by configuration plus email role lists (ADR-0010); sign-in page (GitHub/Google only) at /auth/sign-in.
- Neon databases set up from this sandbox over HTTPS (`npm run neon:setup`): all migrations, app logins, read-only product login, 500 synthetic orders. Audit append-only trigger verified on Neon.
- vercel.json: `web` /, `api` /api/*, `data` /v1/*, internal `puller` (binding from `api` for Run now). Verified with a local `vercel build`.
- 124 tests passing.

## Not done / in progress
- **Not deployed to Vercel yet.** Needs a Vercel token (network secret for api.vercel.com) so env vars can be set without anyone seeing secrets, then: Neon Auth OAuth client for the Vercel domain, trusted domain, deploy, and a first GitHub/Google sign-in by a listed admin.
- No product "push" API: out of MVP scope (PRD 7) and ruled out by ADR-0005.
- Phase 5 (overview counts, CSV export, CI, review pack) not started.
- .env.example still blocked by the repo's deny rule.

## Decisions made (and why)
- New dependencies this session: @neon/auth 0.8.2 (Neon's client for the sign-in page; maintained by Neon, released 2026-10-30), fastify 5.12.8 and @vercel/functions 3.11.3 for data-api/puller (already used by admin-api).
- Vercel: services named `web` and `api` (your choice), `/api` public and `/` the UI, no bindings, real app by default (your choice: it must work for the showcase). New dependency `@vercel/functions` 3.11.3 (attachDatabasePool, recommended by Neon for pg on Fluid compute; released 2026-11-13, maintained by Vercel).
- ADR-0009: UI stack and design preview. Inline styles allowed in the UI's CSP (Radix scroll lock injects a style element); scripts stay 'self' only.
- Fonts: Inter for all UI text (reference picture and video), IBM Plex Mono for keys, codes, dates and numbers (GLOBAL-DESIGN numeric rule). GLOBAL-DESIGN's IBM Plex Sans body font was replaced by Inter on the builder's instruction.
- Glass kept within GLOBAL-DESIGN: hairline + light edge, shadows only on floating layers, tints only for environment ownership.
- Green (advance) is the one forward action per screen (Register product, Generate key, Rotate, Done); indigo (commit) saves inside a card (Save access, Save changes); red for revoke.
- Audit query bug fixed: ordering by a text id put "999" after "1000". Queries now order by the numeric column.

## Broken or risky right now
- Admin app is still local only; the Vercel URL is a design preview, not the gateway.
- Neon branch is named `production`: synthetic data only.
- Keycloak realm changes need a container recreate.

## Next steps (in order)
1. You: connect Vercel (below), turn on Deployment Protection, set the env vars from docs/VERCEL.md (VITE_DEMO=1 until login works).
2. Decide Neon Auth as the cloud login (roles list in our DB, Microsoft/Google sign-in) or another provider; then I wire it.
3. Phase 3 (data API) as a third service. Note: "push" of data by products is ruled out by ADR-0005 (on-prem pulls; products never push in); changing that needs a new ADR.
4. You, on your laptop with Neon: commands below; expect all tests to pass.

## Connect Vercel (once)
1. vercel.com/new, import `SutanSayyid/dmz-itg` (company-owned Vercel account, ADR-0007). Leave Root Directory as the repository root: vercel.json defines the services.
2. Settings: turn on Deployment Protection; add the environment variables in docs/VERCEL.md.
3. Deploy. This work is on `claude/affectionate-heisenberg-cotjiy`.

## Commands to verify the current state
```bash
npm install && npm run setup:env -- --add-missing
```
```bash
npm run infra:up && npm run db:migrate -- all && npm run db:migrate -- test && npm run db:app-users
```
```bash
npm test
```
```bash
npm run lint && npm run build && npm run build:preview
```
```bash
npm run dev
```
Docker databases instead of Neon: prefix with `IGW_DB_SOURCE=local`.

## Questions for a human
- Confirm: is IT's on-prem Postgres only the landing zone for data pulled from cloud DBs?
- Which identity provider will production use, and which for the Vercel test env?
- Are Vercel and Neon on the approved list, under company-owned accounts? (ADR-0007)
- Who in IT owns DMZ placement and the penetration test?
