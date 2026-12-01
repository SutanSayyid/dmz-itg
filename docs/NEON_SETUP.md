# Using Neon for the test databases

Neon replaces the three Postgres containers. Keycloak still runs in Docker on your laptop (or see ADR-0007 for the cloud option). Synthetic data only: never put real data here.

## 1. Create the project (once)
1. Sign in to Neon with the **company-owned** account (ORG_STANDARDS: company-owned accounts only).
2. Create a project, for example `igw-test`. Pick the region closest to you and to where Vercel will run the functions. Postgres 17 is fine: the migrations were tested on 16 and 17.
3. In the project, create four databases, all owned by the project's default owner role:
   `gateway`, `gateway_test`, `landing`, `product_a`.

## 2. Put the connection strings in .env
1. If you have no `.env` yet, run `npm run setup:env` (it creates the other secrets).
2. In Neon's **Connect** dialog, pick each database and turn **connection pooling OFF** (the direct connection). Migrations need a direct connection.
3. Replace these four lines in `.env` with the matching Neon strings:
   ```
   GATEWAY_DB_URL=postgres://...neon.tech/gateway?sslmode=verify-full
   TEST_GATEWAY_DB_URL=postgres://...neon.tech/gateway_test?sslmode=verify-full
   LANDING_DB_URL=postgres://...neon.tech/landing?sslmode=verify-full
   PRODUCT_A_DB_URL=postgres://...neon.tech/product_a?sslmode=verify-full
   ```
   Use `sslmode=verify-full` (Neon shows `require`; the `pg` driver treats them the same and warns about `require`). If connecting fails with an error that mentions `channel_binding`, remove that parameter from the URL. This needs verification on your Neon project.
4. The test database name **must end in `_test`**. The tests refuse to run otherwise, so they can never write to a real database by mistake.

## 3. Create the tables and data
```bash
npm run db:migrate -- all
```
```bash
npm run db:migrate -- test
```
```bash
npm run db:seed
```
```bash
npm test
```
The first command after Neon has been idle can take a few seconds while the database wakes up. That is normal.

## Good to know
- `GATEWAY_DB_PASSWORD` and the other `*_PASSWORD` lines in `.env` are only for the Docker setup. With Neon they are unused.
- Database roles (`igw_admin`, `igw_data`, `igw_puller`) belong to the whole Neon branch, not one database. The migrations create them only if missing.
- Audit entries can never be deleted, by design (S18). To start completely fresh on Neon, delete and recreate the database, or use a new Neon branch.
