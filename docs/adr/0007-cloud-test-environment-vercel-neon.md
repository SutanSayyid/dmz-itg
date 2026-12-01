# ADR-0007: Cloud test environment on Vercel + Neon
Date: 2026-12-01   Status: Proposed (needs EA sign-off: hosting and DB must be on the approved list and company-owned accounts)   Deciders: EA, builder

## Context
The builder wants a shared, always-on test environment in addition to the laptop setup: apps deployed to Vercel, databases on Neon (managed Postgres). The design (DESIGN.md, ADR-0002, ADR-0005) assumes a DMZ, an internal network, long-running processes and an on-prem puller. Vercel and Neon are public cloud services, so several design assumptions do not hold there.

## What changes on Vercel + Neon (and what does not)
| Design assumption | On Vercel + Neon | Consequence |
|---|---|---|
| data-api sits in the DMZ behind IT's WAF | Public internet, Vercel edge in front | Fine for synthetic data. Proves nothing about the DMZ setup. |
| admin-web/admin-api internal network only (ADR-0002) | Public URL | Must add a second gate in front of the admin project (e.g. Vercel Deployment Protection) on top of OIDC. Needs verification which Vercel plan includes it. |
| Separate ports for admin and data plane | No ports; separate URLs | Deploy as **two Vercel projects** (admin, data) from this monorepo, each with its own DB login role. Keeps the plane separation. |
| Keycloak in Docker as the IdP | Vercel cannot host Keycloak (a long-running Java server) | Needs a hosted IdP for the cloud env: a company Entra ID/Okta test app registration (preferred), or Keycloak on a separate container host. **Open: must be decided before Phase 1 is deployed.** |
| Server-side sessions, in-memory rate limiter | Serverless: many short-lived instances, no shared memory | Sessions and rate-limit counters go in Postgres from the start (works locally too). This brings forward the "shared rate-limit store" item from DESIGN 8. |
| Puller is a long-running worker on-prem, pulling outbound | No long-running workers | Puller logic is a function that a scheduler calls: a loop locally, Vercel Cron in the cloud env. Cron frequency limits depend on the Vercel plan (needs verification). It proves the copy logic, not the on-prem network path. |
| Three separate Postgres servers | One Neon project, four databases: gateway, gateway_test, landing, product_a | Same migrations; only URLs change. DB roles are shared across databases in a Neon branch, which the migrations already handle. |
| p95 < 300 ms (PRD 6) | Cold starts and Neon compute auto-suspend add latency | Measure performance on the laptop setup, not on the free tiers. |

## Decision (proposed)
1. Keep docker compose as the reference environment. Every test must pass there.
2. Use Neon for the shared test databases now (synthetic data only, direct connection for migrations, TLS required).
3. Deploy to Vercel per phase once there is something to deploy (from Phase 1), as two projects, with the changes in the table above.
4. Write code so the same app runs in both: a `buildApp()` factory per API, a thin local server, and a thin Vercel entry; sessions and rate limits in Postgres.

## Builder decision on the cloud IdP (2026-12-01)
Ship early with plain Vercel; pick the cloud IdP later (Keycloak on a host, or the company IdP).
How this stays safe meanwhile:
- Phase 1 builds standard OIDC (Authorization Code + PKCE) against the local Keycloak. Any OIDC provider can be swapped in later through `OIDC_ISSUER_URL` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` only, with no code change.
- Until a cloud IdP exists, the admin app is either not deployed to Vercel, or deployed only behind Vercel Deployment Protection with OIDC still required. The admin app is never deployed with login disabled or bypassed (CLAUDE.md: no bypass "for testing").
- The data API needs no IdP (API keys), so it can be deployed to Vercel first.

## Update 2026-12-01
Instead of two Vercel projects, one project with Vercel Services (`web` at `/`, `api` at `/api/*`), which keeps UI and API on one origin (ADR-0008). Deployment Protection still required. Cloud login provider chosen: Neon Auth, pending a check that it can act as an OIDC issuer for us (it issues no group claims, so roles would come from a list in our database).

## Consequences
- No real or production data may ever go to the Vercel/Neon environment. It is a test environment on the public internet.
- The pilot still needs IT's DMZ, WAF, TLS and penetration test. Passing tests on Vercel is not evidence the DMZ deployment is secure.
- Two more secret stores to manage (Vercel env vars, Neon credentials). They must be company-owned accounts with MFA.
- If EA does not approve Vercel/Neon, nothing in the code depends on them: drop this ADR and keep the laptop setup.
