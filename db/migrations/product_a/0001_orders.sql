-- Simulated product_a database (DATA_CONTRACT.md v1.0). Synthetic data only.
CREATE TABLE orders (
  order_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  region     text NOT NULL,
  amount     numeric(14, 2) NOT NULL CHECK (amount >= 0)
);
CREATE INDEX orders_created_at_idx ON orders (created_at);

-- A non-contracted table, so S25 can prove the puller copies only listed tables.
CREATE TABLE internal_notes (
  id   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  note text NOT NULL
);
