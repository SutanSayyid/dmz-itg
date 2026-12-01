# PRD: Integration Gateway   Version 0.1 (MVP)   Last updated <date>

## 1. Goal
Give each cloud product a controlled, auditable way to (a) have its data pulled into the on-prem landing zone and (b) read approved curated datasets, using per-product API keys managed in an admin UI. See VISION.md.

## 2. Users and roles
| Role | What they need to do | Roughly how many |
|---|---|---|
| Gateway Admin | Register products, issue/rotate/revoke keys, assign scopes, register pull connectors, view audit log | 2-3 |
| Gateway Viewer | View products, keys (metadata only) and audit log; cannot change anything | 3-10 (IT security, auditors) |
| Product app (machine) | Call the data API with its key | 1 per product |

Roles come from the identity provider's groups (e.g. `igw-admins`, `igw-viewers`). Anyone without one of these groups is refused.

## 3. User stories

### US-01 Admin login via company SSO
As an admin, I want to log in with company SSO so that no separate passwords exist.
- Given I am not logged in, when I open the admin UI, then I am redirected to the identity provider.
- Given I log in but am in neither group, then I see "No access" and nothing else.
- Given I am idle for 30 minutes, then my session ends and I must log in again.
- Given I click Log out, then my session is destroyed server-side.
Priority: Must

### US-02 Register a product (client)
As an admin, I want to register a product with a name, owner email, environment (dev/prod) and description.
- Name is unique; owner email is required; the product is created with no keys and no scopes.
- The action is written to the audit log with who did it.
Priority: Must

### US-03 Generate an API key (shown once)
As an admin, I want to generate an API key for a product so it can call the data API.
- I choose an expiry (30, 60 or 90 days; default 90; max 90 in prod) and an optional label.
- The full key is displayed exactly once with a Copy button and a warning; after closing the dialog it can never be seen again.
- Only the key's prefix (first 12 characters), label, created by, created at, expires at, last used at and status are visible afterwards.
- The database stores only a hash of the key (verify in SECURITY_TESTS).
- A product may have at most 2 active keys (to allow rotation).
Priority: Must

### US-04 Assign scopes
As an admin, I want to grant a product read access to specific datasets so it sees only what it needs.
- Scopes are picked from a fixed list (e.g. `read:dataset.sales_summary`). Free text is not allowed.
- A new product has no scopes (deny by default).
- Scope changes take effect on the next request and are audited.
Priority: Must

### US-05 Rotate a key
As an admin, I want to rotate a key so a new key works before the old one stops.
- Rotation creates a new key (shown once) and sets the old key to expire after a grace period I choose (1 hour to 7 days, default 24 hours).
- Both keys work during the grace period; after it, only the new one.
Priority: Must

### US-06 Revoke a key
As an admin, I want to revoke a key immediately when it leaks.
- I must type the key prefix to confirm.
- The next request with that key is refused with 401.
- Audit log records who revoked it and the reason entered.
Priority: Must

### US-07 Data API read
As a product app, I want to read an approved dataset with my key.
- `GET /v1/datasets/{dataset}?page_size=&cursor=` with header `Authorization: Bearer <key>`.
- No key or bad key -> 401; valid key without the scope -> 403; unknown dataset -> 404 (same as no scope from the outside is acceptable); over rate limit -> 429 with Retry-After.
- page_size max 500; responses are JSON; only columns defined in the dataset's contract are returned.
Priority: Must

### US-08 Rate limiting
- Default 60 requests per minute per key, configurable per product by an admin.
Priority: Must

### US-09 Audit log
As a viewer, I want to see every admin action and every data API call.
- Admin actions: who, what, target, when, from which IP, before/after values (never secrets).
- API calls: key prefix, product, endpoint, dataset, status code, row count, latency, IP, time.
- Filter by product, actor, action, date range. Export to CSV.
- Nobody, including admins, can edit or delete audit entries from the UI or API.
Priority: Must

### US-10 Pull connector (on-prem pulls)
As an admin, I want to register a product's database as a pull source so its contracted tables are copied into landing on a schedule.
- I enter connection details (stored encrypted), the list of tables from that product's DATA_CONTRACT.md, and a schedule (MVP: every N minutes or manual "Run now").
- Each run copies rows into landing table `<product>__<table>` with load time, and records rows copied and success/failure.
- The connector uses a read-only database user (documented in the UI as required).
Priority: Must

### US-11 Key expiry warnings
- Keys expiring within 14 days are highlighted in the UI. (Email notifications: later.)
Priority: Should

### US-12 Health and status page
- Admin UI shows data API status, last puller run per connector, and counts of 401/403/429 in the last 24 hours.
Priority: Should

## 4. Data
- Entered by users: product details, scopes, connector settings, reasons for revocation.
- From elsewhere: product DB tables (pulled), curated datasets (MVP: seeded synthetic table `sales_summary`).
- Sensitive: API key hashes, connector credentials (encrypted), audit log (contains IPs).

## 5. Rules
- Deny by default everywhere.
- A key belongs to exactly one product. Scopes belong to the product, not the key.
- Prod keys max 90 days. Dev keys max 90 days in MVP.
- A product owner email must be a company address (MVP: any email; validate domain later).

## 6. Non-functional needs
- Security: see DESIGN.md section 7 (threat model) and docs/SECURITY_TESTS.md. All must pass before any demo with real data.
- Performance (MVP): data API p95 under 300 ms for a 500-row page on a laptop.
- Availability (later prod target, to agree with IT): business hours 99.5%; documented manual failover.
- Retention: audit log kept 1 year minimum (confirm with IT/compliance).

## 7. Out of scope (MVP)
Write/push APIs from products, SAP connectivity, email notifications, self-service portal for builders, IP allowlisting (Phase 5 candidate), mTLS (Phase 5 candidate).

## 8. Open questions
| Question | Who answers | Due |
|---|---|---|
| Is IT on-prem Postgres the landing zone only? | IT | Before Phase 4 |
| Production identity provider and group names | IT | Before pilot |
| DMZ placement, WAF/reverse proxy, TLS certificates | IT network/security | Before pilot |
| Audit log retention period | Compliance | Before pilot |
| Who performs the penetration test | IT security | Before pilot |
