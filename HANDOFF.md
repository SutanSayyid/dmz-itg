# Handoff   2026-12-01   by builder (+ Claude)

## Goal of this session
Phase 2 (products, API keys, scopes) plus a redesign of the admin UI to docs/standards/GLOBAL-DESIGN.md with shadcn components and a glass treatment, and a version viewable on Vercel.

## Done
- Phase 0, Neon wiring, Phase 1: see git history (`git log`). Unchanged this session.
- Phase 2 backend (apps/admin-api/src/routes/gateway.ts, packages/core/src/keys.ts):
  - Products: list, read, register, edit (owner, description, rate limit, disable). Name unique; environment fixed.
  - API keys exactly per ADR-0004: `igw_<env>_<keyId>_<secret>`, uniform base62, stored as HMAC-SHA256(pepper). Full key returned once, by create or rotate only.
  - At most 2 live keys per product, enforced under a row lock (two simultaneous creates cannot both pass).
  - Rotate: old key becomes "rotating" until min(own expiry, now + grace 1 h to 7 d); new key shown once.
  - Revoke: needs the typed prefix and a reason.
  - Scopes from the dataset allowlist only (migration 0003 seeds sales_summary and regional_targets; a DB trigger refuses any other scope even from the owner).
  - Every write is admin-only, in a transaction with its audit event. Reads: datasets, audit (per product), overview.
  - `verifyApiKey()` in core, ready for the data API (Phase 3): one null for every failure, constant-time compare, no cache.
- Tests: 90+ passing. New: S1, S2 (behaviour), S3-S6 (via verifyApiKey), S12 (real routes), S17 (now also checks numeric ordering across an id digit boundary), scope allowlist, input validation. Mutation-checked: removing the key cap, revocation in verify, or admin-only writes each fails the matching test.
- UI redesign (apps/admin-web, ADR-0009): Tailwind 4 + shadcn-style components on Radix, GLOBAL-DESIGN tokens in light and dark, Inter + IBM Plex Mono, glass surfaces without resting shadows. Sidebar layout like the reference. Screens: Overview (stat tiles, expiring keys, recent activity), Products (search, frozen header, 10/20/50 paging), Product (environment spine, key-lifetime chart, Keys / Datasets / Activity tabs), Datasets, Audit log (filters). Dialogs: register, generate, show-once key tag (cannot close until "I have stored this key safely"), rotate, typed-prefix revoke, edit. Viewers see no action buttons.
- Design preview for Vercel: `npm run build:preview` builds the same UI with in-browser sample data and no backend. vercel.json deploys only that, with strict security headers and noindex. The real build was checked to contain no preview code.
- Browser end-to-end on the real app (Keycloak + local Postgres): admin registers a product, grants a dataset, generates a key (Done locked until ticked; key gone after Done and after reload), revokes it; activity lists all four events; viewer sees no action buttons and a forged POST gets 403.

## Not done / in progress
- **Vercel not connected yet**: needs you to import the GitHub repo once (steps below). I have no Vercel access from here.
- Not run against Neon from here (no TCP to Postgres in the sandbox). On your laptop: migrations 0002 and 0003, then `db:app-users`, then tests.
- .env.example still blocked by the `Read(./.env.*)` deny rule (missing names listed in the previous handoff in git history, plus nothing new this session).
- Phase 3 (data API) not started.

## Decisions made (and why)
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
1. You: connect Vercel (below) and look at the preview.
2. You, on your laptop with Neon: commands below; expect all tests to pass.
3. You: confirm Phase 2. Then Phase 3 (data API) from docs/BUILD_PLAN.md.

## Connect Vercel (once)
1. vercel.com/new, import `SutanSayyid/dmz-itg` (company-owned Vercel account, ADR-0007).
2. Leave Root Directory as the repository root; vercel.json sets install, build and output. No environment variables are needed: the preview has no backend and no secrets.
3. Deploy. Every push to a branch then gets its own preview URL; this work is on `claude/affectionate-heisenberg-cotjiy`.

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
