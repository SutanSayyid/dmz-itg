# Security tests: your pass/fail checklist

Each line should also exist as an automated test in tests/security/ (Claude writes them). Run them yourself too: automated tests can be wrong.

## API keys
- [ ] S1 After creating a key, the full key is shown once; reopening the product shows only the prefix.
- [ ] S2 In the gateway DB, api_keys has no column containing the full key (ask Claude to show `SELECT * FROM api_keys`).
- [ ] S3 Calling the data API with no key, a random key, a key with one changed character, an expired key and a revoked key all return 401 with the same message.
- [ ] S4 A revoked key fails on the very next request.
- [ ] S5 During rotation both keys work; after the grace period only the new one does.
- [ ] S6 A product cannot have more than 2 active keys.

## Scopes and data
- [ ] S7 A new product's key gets 403 on every dataset.
- [ ] S8 Product A's key cannot read a dataset only Product B is scoped for.
- [ ] S9 page_size=100000 is refused or capped at 500; only allowlisted columns are returned.

## Admin access
- [ ] S10 Opening the admin UI logged out redirects to the login page.
- [ ] S11 nobody1 sees "No access" and cannot call any admin-api route.
- [ ] S12 viewer1 sees no action buttons, and a direct POST to create a key returns 403.
- [ ] S13 A state-changing request without the CSRF token is refused.
- [ ] S14 After 30 minutes idle, the session is gone; after Log out, the old cookie no longer works.
- [ ] S26 The admin API does not answer on port 8000, and the data API has no admin routes.

## Injection and input
- [ ] S15 `/v1/datasets/sales_summary%27%20OR%201=1` returns 404, not data.
- [ ] S16 A malformed cursor returns 400, not a server error.

## Audit
- [ ] S17 Creating, rotating and revoking keys, changing scopes and editing connectors each create an audit entry with the right actor.
- [ ] S18 UPDATE or DELETE on audit_events fails, even as the app's admin DB role.

## Secrets and errors
- [ ] S19 Search the logs for the full key after calling the API: zero matches.
- [ ] S20 Forcing a server error returns a generic message with a request_id and no stack trace.
- [ ] S21 No API response ever contains a connector password.

## Abuse and isolation
- [ ] S22 61 requests in one minute from one key: the 61st returns 429 with Retry-After.
- [ ] S23 Using the igw_data DB role, an UPDATE on products or product_scopes fails.
- [ ] S24 `npm audit` shows no high or critical issues.
- [ ] S25 The puller only copies tables listed for the connector, and refuses to run if its DB user can write.

## Explore (Phase 6, ADR-0011)
- [ ] S27 Structured queries: unknown columns, operators or parameters and badly typed values are 400; values are bind parameters, never SQL text; results match an owner-computed answer for every filter shape.
- [ ] S28 SQL console: viewers get 403; as admin, admin tables, writes, DDL, chained statements, data-modifying CTEs, role changes, file reads and long queries are all refused; results are capped at 1,000 rows; every attempt is audited.
- [ ] S29 App logins: the setup helper refuses to leave an app or reader login with superuser, createrole, createdb, replication or bypassrls.
- [ ] S30 Published datasets: only admins publish/unpublish; only catalogued, publishable, ticked columns are exposed; a product needs the scope; data/explorer roles cannot write published rows; curated datasets cannot be deleted; unpublish removes rows and every grant; all audited.
- [ ] S31 Google Sheets: only admins save sheet connectors and create/revoke change hooks; hook tokens are shown once, stored as HMAC, never returned, and not interchangeable with API keys; any bad token is one uniform 401 and queues nothing; the data role can only call connector_change_ping() and still cannot read connectors; signals coalesce into one follow-up pull; the reader uses a signed read-only assertion; a value that does not fit its published type fails the pull naming the cell.
- [ ] S32 Saved queries: parameters are found only outside strings/comments/casts and compiled to typed bind placeholders; positional $n and non-SELECT text are refused; only admins run, save, change or switch off queries; saving creates a hidden query client with only read:query.<code>; a query key runs only its query and no dataset, a dataset key runs no query; bad, missing or unknown parameters and bad paging are 400; switching access off refuses the key at once; data.* copies are readable by igw_query but not igw_data, and igw_query cannot write or read admin tables.
