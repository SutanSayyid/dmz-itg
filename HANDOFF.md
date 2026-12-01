# Handoff   2026-12-01   by builder (+ Claude)

## Goal of this session
1. Fix cloud sign-in.
2. Publish pulled data as datasets (6b).
3. Take in an actively edited Google Sheet with updates on every edit (6c).

## Done
- **Sign-in (live):**
  - The token exchange now uses `client_secret_basic`, which Neon Auth requires.
  - If the ID token lacks the email claims, they are read from the UserInfo endpoint (subject must match); `email_verified` sent as the string "true" is accepted.
  - Your email is set in `ROLE_ADMIN_EMAILS` on Vercel.
  - Refused sign-ins record which check failed: claim names and types only, never values.
- **6b, publish pulled tables (ADR-0012), live:** Datasets → Publish pulled table. Live-tested on Vercel + Neon.
- **6c, Google Sheets (ADR-0013), live except the Google credential:**
  - **Connection:** product → Data pull → **Google Sheet**: sheet link + tab names. Read-only via a Google service account; row 1 = column names; values land as text.
  - **"Update on every edit":** shows a one-time Apps Script to paste into the sheet. On each edit it sends a "changed" signal (no data) to `/v1/hooks/sheet-change`, and the gateway pulls the sheet. Edits made during a pull trigger exactly one more pull.
  - **Types:** when publishing, sheet columns can be set to numeric, date, boolean and so on. A pull that meets a bad value fails, names the row and column, and keeps the previous rows served.
  - **Live test on Vercel:** sheet connector saved → hook created → simulated edit accepted (202) → the data service woke the puller → the run started "by sheet-change". It stopped at "Google Sheets is not configured", as expected until the credential is added. A wrong token gets 401; the token is never returned again.
- 159 tests passing locally (Docker), plus lint, type checks and build.

## Not done / in progress
- **Google credential (you, see below):** without it, sheet pulls fail with a clear message.
- Scheduled (fallback) pulls don't fire on their own on Vercel; only Run now, publishing and sheet signals wake the puller. Needs Vercel Cron or Schedules (Hobby: legacy cron once a day; Schedules every 15 minutes, per Vercel's docs, needs verification).
- The "No access" page still mentions groups in email-list mode (wording only).
- Phase 5 (overview counts, CSV export, CI, review pack). .env.example is still blocked by the deny rule; it needs EXPLORER_DB_PASSWORD, GOOGLE_SERVICE_ACCOUNT_JSON, GOOGLE_SERVICE_ACCOUNT_EMAIL and DATA_API_PUBLIC_URL added.

## Decisions made (and why)
- Instant updates via a change signal, not data push: data still only moves by pull. Recorded as an exception to ADR-0005 in ADR-0013, for IT security.
- No Google SDK: Node's crypto signs the service-account assertion. No new dependencies.
- The data API role gets exactly one new right: EXECUTE on `connector_change_ping()`. It still cannot read connectors.

## Broken or risky right now
- Everything sheet-related is untested against real Google until the service account exists. The reader is tested against a stand-in Google that checks the signed request.
- The hook token sits in the sheet's script, visible to the sheet's editors. It can only trigger a re-read of that sheet.
- Neon Auth and Google sign-in use shared development apps; production needs company-owned ones.

## Next steps (in order)
1. You: create the Google service account and add it to Vercel (below), then redeploy.
2. You: on a product, Data pull → Google Sheet → paste the link and tabs → Save → Run now. Expect "Succeeded".
3. You: "Turn on" under Update on every edit → paste the script into the sheet (Extensions → Apps Script) → run `igwInstall` once → edit a cell. A run "by sheet-change" should appear within seconds.
4. Datasets → Publish pulled table → pick the sheet's table and set column types → grant to a product → generate a key → use the URL Explore shows.
5. Me: scheduler on Vercel, the "No access" wording, then Phase 5.

## Google service account (once, about 10 minutes)
1. console.cloud.google.com → create (or pick) a project → APIs & Services → enable **Google Sheets API**.
2. IAM & Admin → Service accounts → Create (no roles needed) → Keys → Add key → **JSON** → download.
3. Vercel → dmz-itg → Settings → Environment Variables (Production and Preview):
   - `GOOGLE_SERVICE_ACCOUNT_JSON`: the whole file contents, **Sensitive**.
   - `GOOGLE_SERVICE_ACCOUNT_EMAIL`: the account's email, for example `igw-reader@<project>.iam.gserviceaccount.com`.
4. Redeploy. Share each sheet with that email as **Viewer**.
Do not paste the key into chat or commit it.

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
- IT security: may the DMZ data API accept sheet change signals (`/v1/hooks/sheet-change`) in production? (ADR-0013)
- Who owns the production Google service account, and which sheets may it read?
- Is a raw SQL console acceptable in production? (ADR-0011) May admins publish pulled data in production? (ADR-0012)
- Confirm: is IT's on-prem Postgres only the landing zone? Which identity provider will production use?
