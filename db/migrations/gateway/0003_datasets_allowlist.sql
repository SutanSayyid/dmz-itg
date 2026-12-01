-- Dataset allowlist (US-04, T3/T6). Scopes can only name a dataset listed here.
-- The curated views themselves are created in Phase 3. Synthetic data only.
INSERT INTO datasets (name, source_view, columns, description) VALUES
  ('sales_summary', 'curated.sales_summary',
   '["month", "region", "order_count", "total_amount_idr"]',
   'Monthly order count and revenue per sales region'),
  ('regional_targets', 'curated.regional_targets',
   '["year", "region", "target_amount_idr"]',
   'Yearly revenue target per sales region')
ON CONFLICT (name) DO NOTHING;

-- A scope must name an allowlisted dataset, enforced by the database as well as the API.
CREATE FUNCTION product_scope_must_be_allowlisted() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM datasets WHERE 'read:dataset.' || name = NEW.scope) THEN
    RAISE EXCEPTION 'scope % is not on the dataset allowlist', NEW.scope USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE EXECUTE ON FUNCTION product_scope_must_be_allowlisted() FROM PUBLIC;

CREATE TRIGGER product_scopes_allowlisted
  BEFORE INSERT OR UPDATE ON product_scopes
  FOR EACH ROW EXECUTE FUNCTION product_scope_must_be_allowlisted();
