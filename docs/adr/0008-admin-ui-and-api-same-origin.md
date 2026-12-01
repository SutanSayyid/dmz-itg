# ADR-0008: Admin UI and admin API on one origin (no CORS)
Date: 2026-12-01   Status: Accepted (builder; for EA review)   Deciders: builder

## Context
DESIGN 8 planned CORS on admin-api restricted to the admin UI's origin. The UI and API would then be two origins, with a credentialed cross-origin cookie. On Vercel (ADR-0007) both will be served from one project anyway.

## Options considered
1. Two origins + CORS allowlist: matches the original design; one misconfigured CORS header exposes the admin API to other sites.
2. One origin: admin-api serves everything under `/api`; locally the Vite dev server proxies `/api` to 127.0.0.1:8001, on Vercel the API is a function under `/api`.

## Decision
Option 2. No CORS headers at all. Session cookie is first-party, HttpOnly, SameSite=Strict. State-changing requests also need Origin = ADMIN_ALLOWED_ORIGIN and the session's CSRF token (S13).

## Consequences
- admin-api still listens on its own internal port (8001); only the browser sees one origin.
- The OIDC redirect URI is `<admin origin>/api/auth/callback` (Keycloak realm updated).
- admin-api must never be exposed on the data API's host (ADR-0002 unchanged).
