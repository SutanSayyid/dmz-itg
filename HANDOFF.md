# Handoff   2026-12-01   by builder (+ Claude)

## Goal of this session
1. Fix the cloud sign-in error.
2. Add GitHub sign-in.
3. Phase 6b: publish pulled product data as datasets that other products and dashboards can query with a key.

## Done
- **Sign-in fixed (live):**
  - Cause: Neon Auth only accepts the client secret in the Authorization header (`client_secret_basic`); our OIDC library sent it in the form body, so every Google sign-in ended in "Sign-in failed or expired".
  - Fixed and deployed. A test with a stand-in issuer fails without the fix and passes with it.
  - Your sign-ins at 08:13 and 08:16 UTC then passed Neon Auth but were refused as "not on the admin list" (see Broken or risky).
- **Clearer audit on refused sign-ins:** they now record which check failed (unverified email vs not on the list) and the OAuth error code.
- **Phase 6b, publish pulled data (ADR-0012), live on Vercel:**
  - **Catalog:** the puller records every table it loads (`landing_tables`).
  - **Publish (admins only):** Datasets → "Publish pulled table" → pick a pulled table, tick the columns to expose (none by default; binary and JSON can't be ticked), name it, Publish. A pull starts and fills the rows; every later pull refreshes them.
  - **Read:** the dataset is on the allowlist like the curated ones. Grant it to a product on its Datasets tab, then the product reads it at `/v1/datasets/<name>` with filters, group by and sums. Explore and the SQL console work on it too.
  - **Unpublish:** type the name to confirm. The rows and every product's grant are removed. Curated datasets can't be removed, even by an admin database role.
  - **Live check on Vercel + Neon:**
    - A pull of 500 rows; the catalog lists the columns with kinds; publish → refresh run succeeded.
    - A key without the scope gets 403. With the scope, grouped totals equal the product database's own answer, and the unticked `order_id` never appears.
    - Explore works. Unpublish → 404, and both actions are audited.
- **Test fixes:** S17 could move the audit ID sequence backwards (floating-point `log()`), which made 19 tests fail on repeated runs. Now exact.
- 145 tests passing locally (Docker), plus lint, type checks and build.

## Not done / in progress
- **GitHub sign-in:** Neon has no shared GitHub app, so it needs a GitHub OAuth app you own (steps below). The "Continue with GitHub" button stays on the sign-in page and errors until that is set up.
- Phase 5: overview 401/403/429 counts, CSV export, CI, review pack.
- .env.example is still blocked by the repo's deny rule (EXPLORER_DB_PASSWORD needs adding).

## Decisions made (and why)
- Published data is copied into the gateway database (one shared `published.rows` table), because the data API cannot reach landing and must not create tables at runtime. Recorded in ADR-0012 for EA review: admins can now add allowlist entries, not only migrations.
- Values are kept as exact text and cast per column kind on read. New column kinds: date, timestamp, boolean.
- No new dependencies.

## Broken or risky right now
- **You are not an admin yet:** `ROLE_ADMIN_EMAILS` on Vercel still holds the placeholder (overwritten by me earlier). Set it to the Google email you sign in with (Vercel → dmz-itg → Settings → Environment Variables), then redeploy.
- Publishing a column exposes it to every product later granted that dataset. Leave out personal data (ORG_STANDARDS: personal-data tables must be listed in DATA_CONTRACT.md).
- Google sign-in uses Neon's shared development app (shows Neon branding). Production needs a company-owned app.

## Next steps (in order)
1. You: set `ROLE_ADMIN_EMAILS`, redeploy, sign in with Google.
2. You (optional): GitHub sign-in, steps below.
3. Try it: product → Data pull → Run now; Datasets → Publish pulled table; grant it to another product; Generate key; call the URL Explore shows.
4. Phase 5.

## GitHub sign-in (your GitHub account, about 5 minutes)
1. GitHub → Settings → Developer settings → OAuth Apps → New OAuth App.
   - Homepage URL: `https://dmz-itg.vercel.app`
   - Authorization callback URL: the Neon Auth URL (`OIDC_ISSUER_URL` in Vercel) followed by `/callback/github`.
2. Copy the Client ID; generate a client secret.
3. Neon Console → project → Auth → OAuth providers → GitHub → use your own credentials (paste both). Or, from a terminal on your laptop with the Neon CLI:

```bash
neon neon-auth oauth-provider add --project-id ancient-haze-86663028 --branch production --provider-id github --oauth-client-id <client id> --oauth-client-secret-file <file holding the secret>
```

4. Your GitHub account's primary email must be verified and on `ROLE_ADMIN_EMAILS`.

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
- Is a raw SQL console acceptable in production, or only in test environments? (ADR-0011)
- May admins add datasets from pulled data in production, and should personal-data columns be blocked automatically from DATA_CONTRACT.md? (ADR-0012)
- Confirm: is IT's on-prem Postgres only the landing zone for data pulled from cloud DBs?
- Which identity provider will production use?
- Who in IT owns DMZ placement and the penetration test?
