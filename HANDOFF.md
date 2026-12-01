# Handoff   2026-12-01   by builder (+ Claude)

## Goal of this session
Phase 0, Neon wiring, then Phase 1 (admin login and roles).

## Done
- Phase 0: monorepo, TypeScript strict, ESLint, Vitest, docker compose (3x Postgres + Keycloak), gateway schema with append-only audit log and NOLOGIN roles, synthetic product_a seed, migration runner.
- Neon: project `ancient-haze-86663028` (Singapore, Postgres 18), branch `production`, databases gateway / gateway_test / landing / product_a. packages/core/src/db/config.ts derives each DB from DATABASE_URL (pooled) / DATABASE_URL_UNPOOLED (direct), pins sslmode=verify-full and enables channel binding.
- Phase 1, admin-api (apps/admin-api):
  - OIDC Authorization Code + PKCE (S256) with state and nonce, via openid-client. Single-use login states in Postgres (10 min).
  - Server-side sessions in Postgres (migration 0002): cookie value stored only as SHA-256; 30 min idle timeout, 8 h absolute; HttpOnly, SameSite=Strict, Secure + `__Host-` prefix when served over https.
  - Roles from IdP groups: igw-admins -> admin, igw-viewers -> viewer; missing/malformed claim -> no access, no session, audited `auth.login_denied`.
  - Deny by default: every route needs a session unless marked public (health, login, callback, sso-logout). `requireRole()` for role checks.
  - CSRF: state-changing requests need Origin = ADMIN_ALLOWED_ORIGIN and the session's CSRF token (constant-time compare).
  - helmet headers (CSP default-src 'self', frame-ancestors 'none', no-referrer, HSTS only over https), Cache-Control no-store, 1 MB body limit, 10 s timeouts, uniform errors with request_id, logs redact cookies/CSRF/auth headers and strip the OIDC callback query.
  - Audit events: auth.login, auth.logout, auth.login_denied, auth.login_failed.
  - Connects as its own DB login `igw_admin_app` (member of igw_admin only), created by `npm run db:app-users`.
- Phase 1, admin-web (apps/admin-web): React + Vite. Redirects to login when signed out, shell with Overview / Products / Audit log (empty states naming the phase that fills them), role badge, Log out (ends our session and the IdP session), No access and Signed out pages.
- Same origin for UI and API (ADR-0008): Vite proxies /api; no CORS.
- Tests: 71 passing on Docker Postgres. New: S10 (redirect, PKCE, tampered/replayed/cross-flow callbacks refused, no open redirect), S11, S12, S13, S14, headers/errors/log redaction, S23 extended to sessions. Tests use a real Keycloak login. Mutation check: removing the Origin check, the idle check, or deny-by-default each made the matching test fail.
- Browser end-to-end (real Chromium + Keycloak): admin1 and viewer1 sign in and see the right role; nobody1 lands on No access and gets 401 from /api/me; the session cookie is invisible to page JavaScript; logout ends both our session (401 afterwards) and the Keycloak session (password asked again).

## Not done / in progress
- Not run against Neon: the build sandbox cannot open TCP connections to Postgres. On your laptop run the Neon commands below (migration 0002 and db:app-users are new).
- Not deployed to Vercel. Needs: a Vercel entry for admin-api (`buildApp` is ready for it), `attachDatabasePool` from @vercel/functions, and a cloud IdP (ADR-0007: admin app only behind Vercel Deployment Protection with OIDC on until then).
- .env.example still blocked by the `Read(./.env.*)` deny rule; missing names: GATEWAY_DB_PASSWORD, LANDING_DB_PASSWORD, PRODUCT_A_DB_PASSWORD, KEYCLOAK_ADMIN_PASSWORD, TEST_GATEWAY_DB_URL, DATABASE_URL, DATABASE_URL_UNPOOLED, IGW_DB_SOURCE, ADMIN_API_DB_PASSWORD, and optional ADMIN_API_PORT, ADMIN_GROUP, VIEWER_GROUP, SESSION_IDLE_MINUTES, SESSION_MAX_HOURS, TRUST_PROXY. SESSION_SECRET is no longer used (sessions are random ids checked against the DB).
- S12's "viewer POST to create a key returns 403" uses a test-only admin route until Phase 2 adds the real one.

## Decisions made (and why)
- Phase 1 dependencies, all pinned exactly, each released at least two weeks before use (supply-chain caution, T11), 0 npm audit findings:
  fastify 5.12.8 (DESIGN stack), @fastify/helmet 13.2.0 (security headers), @fastify/cookie 11.1.5 (cookie parsing), openid-client 6.9.0 (DESIGN stack; certified OIDC client), zod 4.6.7 (config validation), react / react-dom 19.3.1, vite 8.3.8, @vitejs/plugin-react 6.3.0, @types/react 19.3.0, @types/react-dom 19.3.0. No session-store or CORS library: sessions are ~80 lines on Postgres, CORS is not needed.
- Earlier: pg, tsx, typescript 6.0.3, eslint, typescript-eslint, vitest, @neon/config 1.14.11, @neon/env 2.1.14 (from `neon init`, unused by our code so far).
- Login-state cookie is SameSite=Lax (the IdP redirect back is cross-site in production); the session cookie is Strict and is set on a page that refreshes to the app, so the first same-origin request carries it.
- `upgrade-insecure-requests` CSP only over https: on http://localhost it would break the post-login redirect.
- Roles are fixed at login; group changes in the IdP take effect at the next sign-in (max 8 h).
- Driver `pg`; direct URL for migrations/tests, pooled for apps. Tests use a separate DB login (igw_admin_test) so a test run never changes the dev app's password.
- igw_data / igw_puller can SELECT products (DESIGN 8 updated). Please confirm.

## Broken or risky right now
- With Neon URLs in .env, everything targets Neon by default; in a sandbox without Postgres network access use `IGW_DB_SOURCE=local`.
- Keycloak realm changes need a container recreate (compose file explains).
- api_keys CHECK allows at most 90 days from created_at; Phase 2 rotation must set old-key expiry to min(current expiry, now + grace).
- Neon branch is named `production`: still a test environment, synthetic data only.

## Next steps (in order)
1. You, on your laptop with Neon: the commands below; expect 71 tests to pass.
2. You: try it in the browser (`npm run dev`, open http://localhost:5173, sign in as admin1 / viewer1 / nobody1).
3. You: confirm Phase 1. Then Phase 2 (products, keys, scopes) from docs/BUILD_PLAN.md.

## Commands to verify the current state
Laptop with Neon (once: `neon login`, `neon env pull`, `npm run setup:env -- --add-missing`):
```bash
npm run infra:up
```
```bash
npm run db:migrate -- all && npm run db:migrate -- test && npm run db:seed && npm run db:app-users
```
```bash
npm test
```
```bash
npm run dev
```
Docker databases instead: prefix each command with `IGW_DB_SOURCE=local`.
```bash
npm run lint && npm run build
```

## Questions for a human
- Confirm: is IT's on-prem Postgres only the landing zone for data pulled from cloud DBs?
- Which identity provider will production use, and which for the Vercel test env?
- Are Vercel and Neon on the approved list, under company-owned accounts? (ADR-0007)
- Who in IT owns DMZ placement and the penetration test?
