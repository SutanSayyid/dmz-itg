-- Synthetic seed for product_a. Safe to run more than once: it only inserts
-- when the tables are empty. Amounts are random IDR values; no real data.
SELECT setseed(0.42);

INSERT INTO orders (created_at, region, amount)
SELECT
  now() - (g * interval '37 minutes'),
  (ARRAY['Jakarta', 'Surabaya', 'Bandung', 'Medan', 'Makassar'])[1 + (g % 5)],
  round((50000 + random() * 4950000)::numeric, 2)
FROM generate_series(1, 500) AS g
WHERE NOT EXISTS (SELECT 1 FROM orders);

INSERT INTO internal_notes (note)
SELECT 'synthetic internal note ' || g
FROM generate_series(1, 5) AS g
WHERE NOT EXISTS (SELECT 1 FROM internal_notes);
