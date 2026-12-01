# ADR-0011: Explore: structured queries on the data API, and an admin-only SQL console
Date: 2026-12-01   Status: Accepted by builder; **needs EA/IT security review** (raw SQL is an exception to a repo rule)   Deciders: builder

## Context
Before issuing a key, admins want to see the data a product (or a dashboard) will get, and to shape it: filter, group, sum. The builder asked for both a structured builder and raw SQL ("sometimes we need to write raw SQL").

The repo rules say no string-built SQL and datasets only from an allowlist (CLAUDE.md, DESIGN 7 T3). A raw SQL box is, by definition, SQL text from a user. That conflict is why this ADR exists.

## Decision
1. **Structured queries on the data API (`/v1`)**, for keys and for the admin preview alike:
   - Parameters: `f.<col>=a,b`, `f.<col>.gte|lte=x`, `group_by`, `sum|avg|min|max`, `count=1`, and in grouped mode `order_by=[-]col` and `limit` (at most 1,000).
   - Column names come only from `DATASET_DEFS` in code (packages/core/src/query.ts). Values are checked by type, then sent as bind parameters.
   - Unknown parameters or columns give 400. Scopes and the rate limit are unchanged.
2. **Explore screen** (`/datasets/<name>`), for admins and viewers:
   - Sends the same parameters through admin-api (`POST /api/explore/query`) and shows the matching `/v1` URL and a curl line, so a dashboard can copy it with its own key.
   - Runs as `igw_explorer_app`: a login whose only group is `igw_explorer`, which has SELECT on `curated.*` and nothing else.
   - Every preview is audited (`explore.query`).
3. **SQL console**, admins only (`POST /api/explore/sql`):
   - One statement that must start with SELECT or WITH, wrapped as a subquery with a 1,001-row limit.
   - Runs inside `BEGIN READ ONLY` with a 5-second statement timeout plus a client-side timeout, and is always rolled back.
   - The connection is destroyed afterwards, so session settings cannot carry over to the next query.
   - The extended protocol refuses multiple statements.
   - Every attempt is audited (`explore.sql`) with the SQL text, row count and error, including attempts refused before reaching the database.
   - API keys can never send SQL.

## Why this is acceptable
The SQL text is not trusted, and does not need to be. The database enforces the boundary:
- The login can only read curated data.
- It has no role it could switch to.
- The transaction is read-only.
- Tests S28 try writes, DDL, chained statements, data-modifying CTEs, `set_config('role', …)`, `SET ROLE`, file reads, admin tables and long queries. All are refused.

## Consequences and limits
- The explorer can see catalog metadata, such as table names in `pg_catalog`, but no admin table data. Acceptable for an internal console; revisit for production.
- A heavy query can still use the database for up to 5 seconds per call. It is admin-only and audited. Production may want a statement cost limit or a replica.
- Phase 6b (planned): let an admin publish pulled landing tables as datasets. That adds dataset rows created at runtime, which changes the "allowlist in config" rule and needs its own review.
- Production: decide with IT security whether the SQL console is allowed at all. It can be turned off by not setting `EXPLORER_DB_PASSWORD` (the endpoints then answer 503).
