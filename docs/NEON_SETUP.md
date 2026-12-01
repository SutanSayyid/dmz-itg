# Using Neon for the databases

Neon project: `dmz-itg` (`ancient-haze-86663028`, region aws-ap-southeast-1, Postgres 18), branch `production`.
Databases on that branch: `gateway`, `gateway_test`, `landing`, `product_a` (all owned by `neondb_owner`). `neondb` is Neon's default and unused.
Keycloak still runs in Docker on your laptop. Synthetic data only: never put real data here.

## How the app finds the databases
`neon deploy` / `neon env pull` write two variables into `.env`:
- `DATABASE_URL`: pooled (PgBouncer). For app request traffic (Vercel functions, from Phase 1).
- `DATABASE_URL_UNPOOLED`: direct. For migrations, seeding and tests (they use SET ROLE and savepoints, which the pooler does not keep).

`packages/core/src/db/config.ts` derives each of our four databases from these by swapping the database name. When either variable is present, Neon is used by default. To use the Docker databases instead, set `IGW_DB_SOURCE=local`.

Driver: `pg` (node-postgres), as Neon's guidance recommends for Vercel (with Fluid compute and `attachDatabasePool` from `@vercel/functions`, added when the first app is built). `pgConfig()` pins `sslmode=verify-full` and turns on channel binding, because `pg` ignores the `channel_binding=require` parameter in Neon's URLs.

## First time on a new laptop
```bash
npm install -g neon@latest
```
```bash
neon login
```
```bash
neon env pull
```
Then create the tables and run the tests against Neon:
```bash
npm run db:migrate -- all && npm run db:migrate -- test && npm run db:seed
```
```bash
npm test
```
The first command after Neon has been idle can take a few seconds while the database wakes up.

## Good to know
- The test database name must end in `_test`. The tests refuse to run otherwise.
- Roles `igw_admin`, `igw_data`, `igw_puller` belong to the whole branch, not one database. The migrations create them only if missing.
- Audit entries can never be deleted, by design (S18). To start fresh, use a new Neon branch (`neon checkout <name> --create`) rather than wiping tables.
- `neon.ts` declares the branch policy: new non-default branches expire after 7 days.
