# Org engineering standards (owned by Enterprise Architecture)
# Do not edit in a platform repo. Change it in the template repo by pull request.

## Approved stack (do not introduce alternatives without an ADR approved by EA)
- Language/framework: <e.g. TypeScript>
- Database: one per product, from the approved list <e.g. vendor 1, vendor 2>, on a company-owned account. Anything else needs an ADR approved by EA.
- Hosting: <approved host(s), company-owned accounts>
- Auth: company SSO via OIDC (<Entra ID / Okta>). Never build username/password login.
- Data sharing: only through the middle integration platform, as defined in docs/DATA_CONTRACT.md. Never connect directly to another product's database or to any on-prem system.

## Security rules (non-negotiable)
- Never commit secrets, keys, passwords or connection strings. Use .env locally and the host's secret store in prod. Keep .env.example up to date with names only.
- Never paste production data, customer data or SAP data into a Claude session. Use synthetic or masked sample data.
- Every table holding personal data must be listed in docs/DATA_CONTRACT.md with its sensitivity.
- Every endpoint requires an authenticated caller unless the PRD says otherwise.

## How to work
- Read docs/PRD.md and docs/DESIGN.md before writing code. If code and docs disagree, stop and ask.
- Work on a branch. Never push directly to main. Open a pull request with a summary.
- Write or update tests for every change. Run tests before saying work is done.
- Any decision that changes the stack, the data model or an integration needs an ADR in docs/adr/.
- Prefer simple, boring solutions. Do not add a new library when an existing dependency will do.
- At the end of every session, rewrite HANDOFF.md using its template.

## Naming
- Repos: <dept>-<platform>
- Database: one per product, named <product>_db
- Branches: feat/<short-name>, fix/<short-name>

## Never
- Never delete data, drop tables, or run migrations against production without a human typing the command.
- Never change another platform's database or repo.
- Never disable a test or a lint rule to make a build pass.
