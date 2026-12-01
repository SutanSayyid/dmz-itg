# ADR-0010: Neon Auth as the OIDC login for the cloud test environment
Date: 2026-12-01   Status: Accepted (builder approved; for EA review)   Deciders: builder

## Context
The Vercel test environment needs an internet-reachable identity provider (ADR-0007). Keycloak runs only on laptops. The builder approved Neon Auth (Managed Better Auth), already part of the Neon project.

## Facts checked
- Neon Auth's OAuth server is a standard OIDC provider: discovery at `<base>/.well-known/openid-configuration`, authorization code with PKCE S256, EdDSA-signed ID tokens with `email` and `email_verified`, end-session endpoint (verified 2026-12-01).
- It issues no custom claims, so no `groups`. Organization roles are only owner/admin/member.
- We host the sign-in and consent pages (`/auth/sign-in`, `/auth/consent` in admin-web). Clients must send `resource` on authorize and token requests.

## Decision
1. admin-api keeps the same openid-client code; Neon Auth is configuration (`OIDC_ISSUER_URL`, `OIDC_CLIENT_*`, `OIDC_RESOURCE`).
2. Roles in this mode come from email allowlists (`ROLE_SOURCE=emails`, `ROLE_ADMIN_EMAILS`, `ROLE_VIEWER_EMAILS`), and only for `email_verified=true`. Deny by default; admin-api refuses to start with an empty admin list.
3. Sign-in is GitHub or Google through Neon Auth. No email/password form is built (ORG_STANDARDS).
4. Laptops keep Keycloak and groups (`ROLE_SOURCE=groups`, the default).

## Consequences
- Role changes in the cloud env are an env var change plus a redeploy; they are not audited in our log (Vercel keeps its own history). Acceptable for a test env; production uses the company IdP's groups.
- Neon Auth's OAuth server is beta. If it changes, only configuration and the two small pages are affected.

## Related: the puller as an internal Vercel service
On Vercel, a forever-polling worker is not possible. The puller also runs as an internal service (`puller`, no public route). admin-api wakes it through a service binding (`PULLER_URL`) plus a shared secret when an admin clicks Run now. On-prem and on laptops the polling worker (`npm run puller`) is unchanged, as ADR-0005 intends.
