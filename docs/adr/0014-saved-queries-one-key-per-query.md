# ADR-0014: Saved SQL queries with one API key per query
Date: 2026-12-02   Status: Accepted by builder; **needs EA and IT security review**   Deciders: builder

## Context
The first query feature (ADR-0011 Explore, ADR-0012 publish) made people visit four screens in order: pull, then publish with ticked columns, then grant the dataset to a product, then create a key. The builder found it disconnected, full of code-speak, and wants the model they know from SAP Business One Service Layer: write a query, save it, call it by name, and give each consumer a key for exactly that result.

## Decision
1. **Every pulled table is queryable:** after each pull, the puller writes a clean copy to `data.<product>__<table>` in the gateway database. The copy has all columns and the source's types, and no internal columns. It is readable only by `igw_explorer` and `igw_query`. If the source's columns change, the refresh is refused (as for landing), because saved queries depend on them.
2. **Saved queries (`saved_queries`):**
   - An admin writes one SELECT (or WITH … SELECT), with named parameters such as `:from_date`, each with a declared type.
   - On save it is test-run read-only with sample values, and its result columns are recorded.
   - Its code (URL name) comes from its name.
   - Changes keep the code, keys and URL, and are audited with the before and after SQL.
3. **One key per query:**
   - Each saved query owns a hidden "query client" product (`purpose = 'query'`) whose only scope is `read:query.<code>`.
   - Key issue, rotation, revocation, the two-live-keys cap, expiry, rate limits and audit are all the existing product mechanisms.
   - Turning access off disables that product, so every key of the query is refused at once; this needs the typed code.
4. **API:** `GET /v1/queries/{code}?<param>=…&$top=&$skip=`.
   - **Checks, in order:** key (401), rate limit (429), query exists (404), scope (403), parameters (400).
   - **Values, never SQL:** callers send values only. Each `:name` becomes a bind placeholder with a fixed cast (`$n::date`). Unknown parameters are refused. Values are checked by type before anything runs.
   - **How it runs:** as `igw_query_app` (a member of `igw_query`: SELECT on `curated.*` and `data.*` only). It runs as a subquery inside a read-only transaction with a 10-second limit; the connection is discarded afterwards.
   - **Paging:** `$top` defaults to 100, at most 1,000. A `next` link is returned when more rows exist.
   - **Errors:** a failing query returns 502 with no SQL details; the reason goes to the log.
5. **Parameter scanning:** `:name` is recognised outside strings, quoted identifiers, dollar quotes, comments and `::` casts. Positional `$1` in saved SQL is refused.
6. **What stays:** the existing dataset API, Explore and publish keep working (ADR-0011, ADR-0012). The Queries page is the recommended path.

## Why this is acceptable
- **Who writes the SQL:** the SQL is written by admins, like the SQL console (ADR-0011). API callers never send SQL; parameter values cannot become SQL.
- **What the SQL can reach:** the database role limits it to curated and pulled data, read-only. Admin tables, keys, sessions, connectors and audit are out of reach (S28, S32).
- **Least privilege:** each key gets exactly its query's rows and columns, no more. That is stricter than whole-dataset scopes.

## Consequences and limits
- **Copies:** pulled data now exists three times (landing, `data.*`, and `published.rows` when published). Fine at MVP sizes; revisit for large tables.
- **Breaking a saved query:** an admin can change one in a way that breaks its consumers. The change is audited; versioning saved queries is a candidate follow-up.
- **Sheet column types:** sheet columns are text in `data.*`, so SQL casts them (`line_total::numeric`). A per-column type setting is a candidate follow-up.
- **Who can save:** a saved query can join anything in `curated` and `data`. Whoever saves it decides what its key exposes, so publishing personal data needs the same care as in ADR-0012.
