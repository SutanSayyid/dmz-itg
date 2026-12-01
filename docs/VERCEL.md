# Deploying on Vercel (services)

One Vercel project, four services, one domain (vercel.json, Vercel Services, Beta):

| Service | Folder | Public path | What it is |
|---|---|---|---|
| `web` | apps/admin-web | `/` (catch-all) | The admin UI, static files built by Vite |
| `api` | apps/admin-api | `/api/*` | The admin API (Fastify). Binding to `puller` (`PULLER_URL`) |
| `data` | apps/data-api | `/v1/*` | The data API products call with their key |
| `puller` | apps/puller | none (internal) | Woken by `api` on Run now (ADR-0010) |

- The `api` service receives the original path (`/api/products`), which is what admin-api already serves (ADR-0008: UI and API on one origin, no CORS).
- One binding: `api` calls `puller` server-side (Run now). The browser calls `/api` and products call `/v1` directly.
- Every service installs the whole npm workspace from the repo root (`cd ../.. && npm ci --include=dev`). Installing inside a workspace folder skips root-level TypeScript and type packages and the build fails.
- `data` and `api` never share a path or handler (ADR-0002); `puller` has no public route.

Checked locally with `vercel build` (CLI 65.16.0): all four services build; routes are `/v1/*` to `data`, `/api/*` to `api`, everything else to `web`; `puller` gets no route. The built `api` bundle serves `/api/health` (200), refuses everything else without a session (401), and refuses to start without an https OIDC issuer.

## Live deployment
- Production: https://dmz-itg.vercel.app (Vercel project `dmz-itg`, team `sutansayyids-projects`). Deployed with `vercel deploy --prod` from the repo root; `.vercelignore` keeps `.env*`, `.neon` and `node_modules` out of the upload.
- Env vars are pushed with `VERCEL_PROJECT=dmz-itg VERCEL_TEAM_ID=... npx tsx scripts/vercel-env.ts` from `.env` (Neon URLs, DB passwords) and `.env.cloud` (cloud-only secrets, OIDC client). Values are never printed.
- Verified live (2026-12-01): health endpoints, 401 without key/session, login redirect to Neon Auth with PKCE and `resource`, our sign-in page, Google hand-off, data API with a key (200/403), Run now through the binding to the puller (500 rows into Neon landing), revoke then 401.
- Two Vercel runtime lessons: listen on `PORT` and never `await app.listen()` on Vercel (the runtime captures the server and that promise never settles); the UI's CSP must allow the Neon Auth origin in `connect-src`.
- Deployment Protection is NOT on for production: it would also block products calling `/v1` with their keys. Admin access is protected by login; data by keys.

## Turn on before using it with anything real
1. **Deployment Protection** on the project (Settings, Deployment Protection), so only your Vercel team can open it (ADR-0007). It applies to all services at once.
2. **A login provider on the internet.** admin-api refuses to start unless `OIDC_ISSUER_URL` is an https issuer, so without one the UI shows "The admin service is not responding". Neon Auth is enabled on the Neon project (ADR-0010).

## Environment variables (Vercel project, for the `api` service)
| Name | Value |
|---|---|
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | From the Neon integration (or copy from `neon env pull`). admin-api uses the pooled one with its own login. |
| `ADMIN_API_DB_PASSWORD` | The password you used for `npm run db:app-users` against Neon. |
| `API_KEY_PEPPER` | 32 random bytes, base64. A new one for the cloud; never reuse the laptop's. Changing it later invalidates every key. |
| `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | From the login provider. |
| `ADMIN_ALLOWED_ORIGIN` | The exact https origin people open, e.g. `https://dmz-itg.vercel.app`. |
| `TRUST_PROXY` | `true` (so audit records the caller's IP, not Vercel's proxy). |
| `OIDC_RESOURCE` | `https://<domain>/api` (Neon Auth requires it). |
| `ROLE_SOURCE`, `ROLE_ADMIN_EMAILS`, `ROLE_VIEWER_EMAILS` | `emails` and the comma-separated lists (ADR-0010). |
| `DATA_API_DB_PASSWORD`, `PULLER_DB_PASSWORD`, `CONNECTOR_ENCRYPTION_KEY`, `PULLER_TRIGGER_SECRET` | For `data` and `puller`. |
| `VITE_NEON_AUTH_URL` (`web`, build time) | The Neon Auth base URL, for the sign-in page. |
| `VITE_DEMO` (optional, `web`) | `1` builds the sample-data design preview instead of the real UI. Useful for Preview deployments. |

Login and CSRF only work on the origin in `ADMIN_ALLOWED_ORIGIN` (the IdP redirect URL and the Origin check both use it). Per-deployment preview URLs will not log in; use the production domain or a fixed branch domain.

## Local
- `npm run dev` as before (Vite proxies `/api` to admin-api on 127.0.0.1:8001).
- `vercel dev` runs all services the Vercel way; it needs the Vercel CLI and the env vars above.
