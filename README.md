# Integration Gateway: build pack (start here)

This folder is a ready-to-use starting repo for the **middle integration platform** (the "DMZ gateway").
Copy the whole folder into a new Git repo, open it with Claude Code, and follow `docs/BUILD_PLAN.md` phase by phase.

## What you will have at the end of the MVP (all running on your laptop)
1. An **admin web app** where you log in through a company-style login page (a local Keycloak that imitates Entra ID / Okta).
2. In it you can **register a product** (client), **generate an API key** (shown once), give it **scopes**, **rotate** it and **revoke** it.
3. A **data API** that a product calls with that key to read approved datasets, with scope checks, rate limits and an audit log.
4. A **puller** that copies data from a simulated product database into a simulated on-prem landing database (on-prem pulls; products never push in).
5. A **security test checklist** you run yourself to prove it behaves correctly.

## Read in this order
| # | File | Why |
|---|---|---|
| 1 | docs/VISION.md | What this is and why |
| 2 | docs/PRD.md | What it must do, with acceptance criteria |
| 3 | docs/DESIGN.md | How it is built, threat model, security controls |
| 4 | docs/adr/ | Why the key decisions were made |
| 5 | CLAUDE.md | Rules Claude follows in this repo |
| 6 | docs/BUILD_PLAN.md | Phases, the prompt to give Claude for each, and how to test |
| 7 | docs/SECURITY_TESTS.md | Your pass/fail checklist |
| 8 | HANDOFF.md | Where the last session stopped (Claude rewrites it every session) |

## Assumptions (change these files if any are wrong)
- **IT on-prem Postgres = landing zone only.** Still unconfirmed. The MVP simulates it with a local Docker Postgres, so if the answer changes only connection settings change, not the design.
- **Company login = OIDC** (Entra ID, Okta or similar). Locally simulated with Keycloak in Docker.
- **Stack = TypeScript end to end** (see ADR-0006). Chosen so one language covers UI and backend.
- **You have Docker** (Docker Desktop, Rancher Desktop or Podman). Check licensing: Docker Desktop needs a paid subscription for larger companies. This needs verification with IT.

## What this MVP does NOT prove
It proves the gateway **works** and that the controls you can test locally **behave**. It does not prove it is **secure enough for production**. That needs IT's network review (DMZ placement, WAF/reverse proxy, TLS) and an independent penetration test before real data goes through it.
