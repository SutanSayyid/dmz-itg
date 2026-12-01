-- Phase 3: curated datasets (synthetic stand-in for the on-prem curated zone)
-- and per-key rate-limit counters kept in Postgres so they hold across
-- serverless instances (ADR-0007). Synthetic data only.

CREATE SCHEMA curated;
REVOKE ALL ON SCHEMA curated FROM PUBLIC;

-- row_id is the keyset-pagination key. It is never returned to callers
-- (not in the dataset's column allowlist).
CREATE TABLE curated.sales_summary (
  row_id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  month            date NOT NULL,
  region           text NOT NULL,
  order_count      integer NOT NULL CHECK (order_count >= 0),
  total_amount_idr numeric(16, 2) NOT NULL CHECK (total_amount_idr >= 0),
  UNIQUE (month, region)
);

CREATE TABLE curated.regional_targets (
  row_id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  year              integer NOT NULL,
  region            text NOT NULL,
  target_amount_idr numeric(16, 2) NOT NULL CHECK (target_amount_idr >= 0),
  UNIQUE (year, region)
);

-- 24 months x 5 regions of plausible synthetic figures (deterministic).
INSERT INTO curated.sales_summary (month, region, order_count, total_amount_idr)
SELECT m::date,
       r.region,
       (300 + (extract(month FROM m)::int * 17 + r.n * 53) % 400)::int,
       round(((300 + (extract(month FROM m)::int * 17 + r.n * 53) % 400) * (1850000 + r.n * 125000))::numeric, 2)
FROM generate_series(date '2025-01-01', date '2026-12-01', interval '1 month') AS m
CROSS JOIN (VALUES (1, 'Jakarta'), (2, 'Surabaya'), (3, 'Bandung'), (4, 'Medan'), (5, 'Makassar')) AS r (n, region)
ORDER BY m, r.n;

INSERT INTO curated.regional_targets (year, region, target_amount_idr)
SELECT y, r.region, (1.1e10 + r.n * 1.5e9 + (y - 2025) * 9e8)::numeric(16, 2)
FROM generate_series(2025, 2027) AS y
CROSS JOIN (VALUES (1, 'Jakarta'), (2, 'Surabaya'), (3, 'Bandung'), (4, 'Medan'), (5, 'Makassar')) AS r (n, region)
ORDER BY y, r.n;

-- Fixed one-minute windows per key. The data API increments atomically with
-- INSERT .. ON CONFLICT and refuses the request once count > the product's limit.
CREATE TABLE rate_limit_windows (
  api_key_id   uuid NOT NULL REFERENCES api_keys (id),
  window_start timestamptz NOT NULL,
  count        integer NOT NULL DEFAULT 0,
  PRIMARY KEY (api_key_id, window_start)
);
REVOKE ALL ON rate_limit_windows FROM PUBLIC;

-- data-api (igw_data): read curated data, keep its own counters. Nothing else new.
GRANT USAGE ON SCHEMA curated TO igw_data;
GRANT SELECT ON curated.sales_summary, curated.regional_targets TO igw_data;
GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limit_windows TO igw_data;
