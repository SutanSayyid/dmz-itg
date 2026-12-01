# Handoff   2026-12-01   by builder (+ Claude)

## Goal of this session
Run the MVP end to end on Vercel + Neon, then add querying: admins and viewers can explore a dataset before a key is issued, and products and dashboards use the same query with their key.

## Done
- **Live on Vercel** at https://dmz-itg.vercel.app with services `web` (/), `api` (/api/*), `data` (/v1/*) and an internal `puller`, all on Neon. Verified live:
  - The data API with a key gives 200, and 403 for an ungranted dataset.
  - Run now goes admin-api → binding → puller and copies 500 rows into Neon landing.
  - A revoked key gives 401.
- **Neon Auth login chain is live**: /api/auth/login → Neon Auth → our sign-in page (GitHub/Google). Waiting on your real Google email in `ROLE_ADMIN_EMAILS` (see Broken or risky).
- **Phase 6a, querying (ADR-0011):**
  - **Data API structured queries:**
    - Filters: `f.<col>=a,b`, `f.<col>.gte|lte=`.
    - Grouped mode: `group_by`, `sum|avg|min|max`, `count=1`, `order_by`, `limit` (at most 1,000).
    - Columns come from a code allowlist; values are bind parameters.
  - **Explore screen** (Datasets → Explore), for admins and viewers:
    - Query builder, single-series bar chart and result table.
    - The exact `/v1` URL and a curl line to copy into a product or dashboard.
  - **SQL console** (admins only):
    - One read-only SELECT as `igw_explorer_app`, which can read curated data only.
    - 5 s limit and 1,000-row cap; the connection is thrown away after each statement.
    - Every attempt is audited.
  - Verified live on Vercel: the preview rows equal the data API rows for the copied URL with a key; admin tables, writes and role switching are refused; audit entries are written.
- **Bugs found and fixed this session:**
  - Filters on the data API used the wrong `$n` placeholder. Every filtered call failed; it was found in the browser check. A new end-to-end test compares every filter shape with an owner-computed answer.
  - On Neon the app-login setup failed on re-run, because a non-superuser owner may not restate NOSUPERUSER. Logins are now created unprivileged and their attributes checked afterwards (test S29).
- 137 tests passing locally (Docker); lint and type checks clean.

## Not done / in progress
- **Phase 6b, publish pulled data as datasets:** an admin picks a landing table and columns, and the puller materialises it into a `published` schema readable by the data API and Explore. Explore today covers the curated datasets only. Needs review: it adds dataset rows created at runtime (ADR-0011).
- Phase 5: overview 401/403/429 counts, CSV export, CI, review pack.
- No product "push" API: out of MVP scope (PRD 7) and ruled out by ADR-0005.
- .env.example is still blocked by the repo's deny rule (EXPLORER_DB_PASSWORD needs adding there).

## Decisions made (and why)
- **Raw SQL is an exception to the "no string-built SQL" rule**, approved by you for admins only. It is safe because the database login cannot read or change anything but curated data, not because the text is checked. Recorded in ADR-0011 and flagged for EA/IT security review. It can be turned off by leaving `EXPLORER_DB_PASSWORD` unset.
- API keys never get SQL. Products and dashboards use the structured parameters only.
- Chart colour: advance green stepped to `#6a9a2c` (light) and `#7ab034` (dark) so bars pass 3:1 contrast on the card (checked with a palette validator). The table below the chart carries the same numbers.
- `scripts/vercel-env.ts` no longer pushes `ROLE_ADMIN_EMAILS` / `ROLE_VIEWER_EMAILS` unless run with `--with-role-lists`. Who is admin is set by a person in Vercel.
- No new dependencies this session.

## Broken or risky right now
- **`ROLE_ADMIN_EMAILS` on Vercel was overwritten with the dummy placeholder** by an env push this session, before the script was fixed. If you had already put your Google email there, set it again in Vercel (Settings → Environment Variables), then redeploy.
- Neon branch is named `production`: synthetic data only.
- The SQL console can keep the database busy for up to 5 s per call (admin-only, audited).
- The explorer login can see table names in the Postgres catalog (no data). Revisit for production.

## Next steps (in order)
1. You: set `ROLE_ADMIN_EMAILS` to your Google email in Vercel, redeploy, sign in at https://dmz-itg.vercel.app, and try Datasets → Explore.
2. Confirm Phase 6b (publish pulled landing tables as datasets), then I build it.
3. Phase 5 (overview counts, CSV export, CI, review pack).

## Commands to verify the current state
```bash
npm install && npm run setup:env -- --add-missing
```
```bash
npm run infra:up && npm run db:migrate -- all && npm run db:migrate -- test && npm run db:app-users
```
```bash
IGW_DB_SOURCE=local npm test
```
```bash
npm run lint && npm run build && npm run build:preview
```
```bash
IGW_DB_SOURCE=local npm run dev
```
Neon from a machine without port 5432: `npm run neon:setup`.

## Questions for a human
- Is a raw SQL console acceptable in production at all, or only in test environments? (ADR-0011)
- Confirm: is IT's on-prem Postgres only the landing zone for data pulled from cloud DBs?
- Which identity provider will production use?
- Are Vercel and Neon on the approved list, under company-owned accounts? (ADR-0007)
- Who in IT owns DMZ placement and the penetration test?
