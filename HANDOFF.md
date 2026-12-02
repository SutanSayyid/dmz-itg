# Handoff   2026-12-02   by builder (+ Claude)

## Goal of this session
1. Make Google Sheet updates fast and reliable.
2. Replace the disconnected "publish → grant → key" flow with one place: write a query, save it, and give it its own API key (like SAP Business One Service Layer SQL queries).

## Done
- **Google service account live:** `testing-dmz@testing-dmz.iam.gserviceaccount.com`, key stored on Vercel as a Sensitive variable. Your "PO Lines" sheet (29,099 rows) pulls successfully.
- **Speed and reliability (live):**
  - The apps run in Vercel's Singapore region, next to Neon: a 29k-row sheet pull dropped from about 50 s to **5.5 s**.
  - Bigger insert batches.
  - Follow-up pulls (edits during a pull) always run.
  - Run now starts an already-queued run.
  - Runs stuck "running" for 10 minutes are failed so they can't block a sheet.
- **Phase 7, saved queries (ADR-0014), live:**
  - **Queries page:** a table browser (every pulled table, all columns, by its real name and source), an SQL editor, `:parameters` as typed inputs, Run, results, Save.
  - **API access on each saved query:**
    - Create keys (one set per query), shown once with the ready URL and examples (curl, JavaScript, Python, Excel/Power BI). Revoke keys.
    - Turn access off (typed code).
  - **API:** `GET /v1/queries/{code}?param=…&$top=&$skip=`. Values only, typed bind parameters, read-only, 10 s limit, paged with `next`.
  - **Live check:** save → key → 200 with rows in about 0.4 s; a bad value or unknown parameter gets 400; the key reads no dataset (403); access off gets 401.
- **Wording and design fixes:**
  - Navigation: Queries / Apps & sources / Datasets.
  - The "Data access" tab explains itself.
  - The run history says who or what started a run.
  - New sign-ins are recorded by email, not account id.
  - Dark scrollbars in dark mode; Select all in the publish dialog; nothing scrolls sideways on a phone.
- **Second round from your feedback (live):**
  - **One way to make API keys:** on a saved query. The menu is Overview / Sources / Queries & API keys / Audit log.
  - **Older screens:** Datasets and the older product key tabs are only shown where older keys or grants exist.
  - **Masked keys:** shown as `igw_dev_ek2S••••••••` and not selectable; the full key appears only once.
  - **Sources list:** shows what each source is connected to and its last pull.
  - **Pull now:** in the Queries table list for tables not yet copied for queries.
  - **Layout and wording:** the Runs box no longer stretches; names everywhere instead of account ids.
- 172 tests passing locally (Docker); lint, type checks, build and preview build clean.

## Not done / in progress
- **Your sheet isn't queryable yet:** it shows in the Queries table list with **Pull now**. One click makes the queryable copy (`data.sheetttt__po_lines`).
- A smoke-test query "Smoke revenue by region" (synthetic, access off) is in the Queries list. Deleting queries isn't built yet; turning access off is.
- Sheet columns are text in queries: cast in SQL (`line_total::numeric`, `to_date(po_date, 'DD/MM/YYYY')`). A per-column type setting is a candidate follow-up.
- Scheduled pulls still don't fire on their own on Vercel (edits and Run now do).
- Phase 5 (overview counts, CSV export, CI, review pack). .env.example is still blocked by the deny rule; it needs EXPLORER_DB_PASSWORD, QUERY_DB_PASSWORD, GOOGLE_SERVICE_ACCOUNT_JSON, GOOGLE_SERVICE_ACCOUNT_EMAIL and DATA_API_PUBLIC_URL added.

## Decisions made (and why)
- **Key per saved query** (your choice). Each query gets a hidden "query client" product, so every existing key safeguard (show once, hash, rotation, cap, expiry, rate limit, audit) applies unchanged.
- **Exact results, flexible values:** the saved SQL decides the result; the app only fills declared parameters and pages through.
- **A separate database login for API queries** (`igw_query_app`): it can read curated and pulled data only.
- Pulled data is copied once more into `data.*` for querying (ADR-0014 lists the trade-off).
- No new dependencies.

## Broken or risky right now
- Whoever saves a query decides what its key exposes; leave personal data out unless every holder of that key may see it.
- Changing a saved query changes what existing keys get from the next call (audited, not versioned).
- The Google service-account key passed through the chat session; rotate it before any production use.

## Next steps (in order)
1. You: edit a cell in the sheet (or Run now), then go to **Queries → New query** and click **PO Lines** in the table list.
2. You: write the query your dashboard needs, Run, Save, then **Create API key** and paste the example into your app.
3. Me, if you want: a per-column type setting for sheet columns, deleting queries, and a scheduler on Vercel.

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
- EA/IT security: are saved SQL queries with one key per query acceptable for production? (ADR-0014; also ADR-0011 to 0013)
- May the DMZ data API accept sheet change signals in production? (ADR-0013)
- Who owns the production Google service account, and which sheets may it read?
- Confirm: is IT's on-prem Postgres only the landing zone? Which identity provider will production use?
