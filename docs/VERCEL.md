# Deploying on Vercel (services)

One Vercel project, two services, one domain (vercel.json, Vercel Services, Beta):

| Service | Folder | Public path | What it is |
|---|---|---|---|
| `web` | apps/admin-web | `/` (catch-all) | The admin UI, static files built by Vite |
| `api` | apps/admin-api | `/api/*` | The admin API (Fastify), one Vercel Function on Fluid compute |

- The `api` service receives the original path (`/api/products`), which is what admin-api already serves (ADR-0008: UI and API on one origin, no CORS).
- No bindings: no service calls another server-side. The browser calls `/api` directly.
- Both services install the whole npm workspace from the repo root (`cd ../.. && npm ci --include=dev`). Installing inside a workspace folder skips root-level TypeScript and type packages and the build fails.
- The Phase 3 data API will be a third service with its own public path. Note it must never share a path or handler with `api` (ADR-0002).

Checked locally with `vercel build` (CLI 65.16.0): both services build, routes are `/api/*` to `api` and everything else to `web`, and the built `api` bundle serves `/api/health` (200) and refuses everything else without a session (401).

## Turn on before using it with anything real
1. **Deployment Protection** on the project (Settings, Deployment Protection), so only your Vercel team can open it (ADR-0007). It applies to all services at once.
2. **A login provider on the internet.** admin-api refuses to start unless `OIDC_ISSUER_URL` is an https issuer, so without one the UI shows "The admin service is not responding". Planned: Neon Auth (see HANDOFF).

## Environment variables (Vercel project, for the `api` service)
| Name | Value |
|---|---|
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | From the Neon integration (or copy from `neon env pull`). admin-api uses the pooled one with its own login. |
| `ADMIN_API_DB_PASSWORD` | The password you used for `npm run db:app-users` against Neon. |
| `API_KEY_PEPPER` | 32 random bytes, base64. A new one for the cloud; never reuse the laptop's. Changing it later invalidates every key. |
| `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | From the login provider. |
| `ADMIN_ALLOWED_ORIGIN` | The exact https origin people open, e.g. `https://dmz-itg.vercel.app`. |
| `TRUST_PROXY` | `true` (so audit records the caller's IP, not Vercel's proxy). |
| `VITE_DEMO` (optional, `web`) | `1` builds the sample-data design preview instead of the real UI. Useful for Preview deployments. |

Login and CSRF only work on the origin in `ADMIN_ALLOWED_ORIGIN` (the IdP redirect URL and the Origin check both use it). Per-deployment preview URLs will not log in; use the production domain or a fixed branch domain.

## Local
- `npm run dev` as before (Vite proxies `/api` to admin-api on 127.0.0.1:8001).
- `vercel dev` runs both services the Vercel way; it needs the Vercel CLI and the env vars above.
