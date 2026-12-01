# ADR-0013: Google Sheet connectors and update-on-edit change signals
Date: 2026-12-01   Status: Accepted by builder; **needs IT security and EA review** (an inbound call, an exception to ADR-0005)   Deciders: builder

## Context
Some shared data lives in a Google Sheet that people keep editing. The builder wants products and dashboards to see each edit, not data that is hours old. The gateway only pulls from PostgreSQL, and only on demand or on a schedule. ADR-0005 also says nothing pushes into the gateway.

## Decision
1. **Connector kind `google_sheet`:**
   - An admin gives the sheet link and tab names. The puller reads the tabs with a Google service account limited to the read-only Sheets scope.
   - The sheet must be shared (Viewer) with that account's email, so nothing else is readable.
   - No Google SDK: the service account token is a JWT signed with Node's crypto and exchanged at Google's token endpoint.
2. **Landing:** row 1 holds the column names, each turned into a safe lower-case name (duplicates get `_2`, blanks become `column_N`). Every value is stored as exact text in `<product>__<tab>`. Empty rows are skipped. Limits: 100,000 rows and 200 columns per tab.
3. **Types:** when publishing, an admin may publish a text column as integer, numeric, date, timestamp or boolean. Each pull checks every value of such a column. A value that does not fit fails the run with the row and column named, and the previous rows stay served.
4. **Change signal (the exception):**
   - The sheet's Apps Script (installable *on change* trigger) sends `POST /v1/hooks/sheet-change` with a per-connector hook token (`igw_hook_<id>_<secret>`). The signal carries **no data**; the gateway then pulls the sheet itself.
   - **Token handling:** shown once, stored as HMAC-SHA256 with the API key pepper, never returned again. Not interchangeable with API keys.
   - **Database rights:** the data API role still cannot read connectors. It may only call `connector_change_ping()`, a SECURITY DEFINER function with a pinned search_path. The function checks the token hash, the connector kind and that the product is enabled, then queues at most one pull.
   - **Bursts of edits:** signals that arrive while a pull is queued or running set `change_pending`, and the puller queues exactly one follow-up pull. A burst of edits therefore costs at most two pulls.
   - **Audit and errors:** every signal is audited (`connector.change_signal`) with the token prefix only. Any token problem gets the same 401.
   - **Waking the puller on Vercel:** the data service has a binding to the internal puller. On-prem, the polling worker picks the run up.
5. A fallback schedule is still available per connector.

## Why this is acceptable
- **Data direction:** data still only moves by pull, from the sheet to on-prem. The inbound call is a "please re-read" bell.
- **Worst case for a leaked token:** extra re-reads of one sheet, bounded by the coalescing. A wrong token does nothing.
- **Who can see the token:** anyone who can edit the sheet's script. That's acceptable for the same reason.

## Consequences and limits
- "Instant" means seconds after the edit plus the pull time. Google sends the trigger after the edit is saved [Medium confidence on exact timing; needs verification in use].
- Dates must be typed as `yyyy-mm-dd` (or formatted so) to be published as dates.
- A changed header row changes the landing table's shape, and the run is refused (as for databases). Unpublish or ask IT to migrate the landing table.
- **Vercel note:** scheduled (fallback) pulls do not fire on their own on Vercel yet; only signals, Run now and publishing wake the puller. A scheduler (Vercel cron or Schedules) is a follow-up.
- **Production:** IT must agree to expose `/v1/hooks/sheet-change` on the DMZ API (behind the WAF), and the company should own the Google service account.
