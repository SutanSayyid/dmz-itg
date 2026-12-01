# ADR-0012: Admins publish pulled landing tables as datasets
Date: 2026-12-01   Status: Accepted by builder; **needs EA review** (changes "datasets only from config")   Deciders: builder

## Context
Products' data is pulled into landing (ADR-0005), but the data API could only serve curated datasets defined in code. The builder wants pulled data to be shareable: an admin picks what another product or a dashboard may read, then grants it with the usual scopes.

The landing database is separate from the gateway database. The data API reads only the gateway, and in production landing sits on-prem.

## Decision
1. **Catalog:** after each successful pull, the puller records what it loaded (`landing_tables`: table, product, source table, columns with source types, row count, run). admin-api reads this catalog and never connects to landing.
2. **Publish (admins only, audited `dataset.publish`):**
   - The admin picks a landing table, a dataset name and the columns to expose. Nothing is ticked by default.
   - Column names must exist in the catalog and match `[a-z][a-z0-9_]*`. Internal `_` columns and `row_id` are refused.
   - Only these types can be published: integers, numerics, text, uuid, date, timestamp and boolean. Binary, JSON and time-of-day columns can't be.
   - Publishing adds a `datasets` row of kind `published` and queues a pull.
3. **Storage:** `published.rows(dataset, row_id, data jsonb)`, one shared table refreshed by the puller after each pull from the rows it just read.
   - No table is created at runtime.
   - Values are stored as exact text and read back with a fixed cast per column kind.
4. **Read:** the data API and Explore build the definition from the `datasets` row. Each query adds `dataset = $n` as a bind parameter. Structured-query rules, scopes, rate limits and audit are unchanged.
5. **Unpublish (admins only, typed name, audited `dataset.unpublish`):** in one transaction, every product's grant for the dataset is removed and the dataset row deleted; its rows go by cascade. A trigger stops any role from deleting a curated dataset.
6. **Roles:**
   - igw_puller: write the catalog and published rows.
   - igw_admin: read the catalog; insert and delete datasets.
   - igw_data and igw_explorer: read published rows only.

## Why this is acceptable
The repo rule is "datasets come from an allowlist in config, never from user input". The allowlist is still the `datasets` table, and a product still needs an admin-granted scope. What changes is that an admin, not only a reviewed migration, can add an entry. Column names reach the SQL text only after matching the strict identifier pattern, both at publish time and when the definition is built. All values are bind parameters.

## Risks and follow-ups
- **Personal data:** an admin could publish a personal-data column. The dialog warns, publishing is audited, and nothing is exposed until ticked. ORG_STANDARDS requires personal-data tables in DATA_CONTRACT.md; a later step could block columns the contract marks as personal.
- **Size:** each refresh replaces all rows of a dataset, which is fine for the MVP limit of 100,000 rows per table. Larger data needs incremental loads.
- **Shape drift:** if the source drops a published column, the refresh fails the run with a clear message. The admin unpublishes and republishes.
