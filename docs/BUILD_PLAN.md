# Build plan: Integration Gateway MVP (local)

How to use: one phase = one or two Claude Code sessions. Start each session with the prompt shown, let Claude work, then run the "Test it yourself" steps. Only move on when every step passes. End each session with: *"Rewrite HANDOFF.md using its template."*

Rough effort for a non-specialist with Claude: 2-4 weeks part-time [Low confidence: depends heavily on experience with Docker and the terminal].

## Phase 0: Skeleton and local infrastructure
**Prompt:** "Read CLAUDE.md, docs/PRD.md and docs/DESIGN.md. Do Phase 0 of docs/BUILD_PLAN.md: create the monorepo folders, package.json workspaces, TypeScript strict config, lint, Vitest, and infra/docker-compose.yml with three Postgres containers (gateway, landing, product_a) and Keycloak with a realm export containing test users admin1 (igw-admins), viewer1 (igw-viewers) and nobody1 (no group). Seed product_a with a synthetic orders table. Add db/migrations for the gateway tables in DESIGN section 4 including the audit_events no-update/no-delete trigger and the three DB roles. Update the How to run section of CLAUDE.md."
**Test it yourself:**
- [ ] `docker compose up -d` starts 4 containers with no errors.
- [ ] You can open Keycloak at localhost:8080 and see the 3 test users.
- [ ] `npm test` runs (even if there are few tests) and passes.
- [ ] Ask Claude: "Show me that UPDATE on audit_events fails." It should fail with an error.

## Phase 1: Admin login and roles
**Prompt:** "Do Phase 1: admin-api OIDC login with Keycloak (Authorization Code + PKCE), server-side session, 30-minute idle timeout, logout, /me, role mapping from groups, CSRF protection, helmet headers. admin-web: login redirect, No access page, empty shell with navigation. Add tests for S10-S14 in docs/SECURITY_TESTS.md."
**Test it yourself:** S10-S14. Log in as admin1, viewer1 and nobody1 and check each sees the right thing.

## Phase 2: Products, keys and scopes (the core)
**Prompt:** "Do Phase 2: products CRUD, API key generate/rotate/revoke exactly as DESIGN section 6 and PRD US-02 to US-06, scopes (US-04) from the datasets allowlist, audit events for every action, and the UI screens and flows in DESIGN section 3 including the show-once modal and typed-prefix revoke. Viewers see no action buttons and the server refuses their writes. Add tests for S1-S6, S12, S17-S18."
**Test it yourself:** S1-S6, S12, S17, S18. Generate a key, close the modal, confirm you can never see it again.

## Phase 3: Data API
**Prompt:** "Do Phase 3: data-api on port 8000 as DESIGN section 5: key verification, scopes, seeded curated.sales_summary view with synthetic data, keyset pagination, column allowlist, uniform errors, per-key rate limit, header redaction in logs, API call audit, separate igw_data DB role. Add tests S7-S9, S15-S16, S19-S23, S26. Add a scripts/try-api.sh that calls the API with a key passed as an argument."
**Test it yourself:** S7-S9, S15-S16, S19-S23, S26 using scripts/try-api.sh or a tool like Bruno/Insomnia.

## Phase 4: Puller (on-prem pull)
**Prompt:** "Do Phase 4: connectors screen and API (US-10) with AES-256-GCM encrypted password, read-only user check, puller worker that copies the contracted tables from product_a into landing as product_a__orders with _loaded_at and _run_id, Run now button, run history, audit events. Add test S25."
**Test it yourself:** S25. Add a row in product_a, click Run now, see it in landing.

## Phase 5: Hardening and review pack
**Prompt:** "Do Phase 5: overview page (US-11, US-12), audit CSV export, npm audit clean, Dependabot config, CI workflow running lint, typecheck, tests and npm audit, then write docs/RUNBOOK.md fully and a docs/SECURITY_REVIEW_PACK.md summarising controls, test results and known limits for IT."
**Test it yourself:** Every item in SECURITY_TESTS.md passes. Then hand the review pack to IT.

## Later (needs IT, not in MVP)
DMZ deployment behind WAF, real IdP, IT Postgres as landing, shared rate-limit store, IP allowlisting or mTLS per product, penetration test, SAP.
