-- Phase 6c (ADR-0013): Google Sheet connectors and change signals.
--
-- A connector is now either a PostgreSQL database (as before) or a Google
-- Sheet read with a read-only service account. For sheets, `tables` holds the
-- landing table names derived from the tab names in `sheet_tabs`.
--
-- Change signal: the sheet's Apps Script sends a hook token to the data API
-- on each edit. Only the token's HMAC is stored (like API keys). The data API
-- role cannot read connectors; it may only call connector_change_ping(), which
-- checks the token and queues ONE pull. A signal carries no data: the data is
-- still pulled by the puller (ADR-0005).

ALTER TABLE connectors
  ADD COLUMN kind text NOT NULL DEFAULT 'postgres' CHECK (kind IN ('postgres', 'google_sheet')),
  ADD COLUMN spreadsheet_id text CHECK (spreadsheet_id IS NULL OR spreadsheet_id ~ '^[A-Za-z0-9_-]{20,100}$'),
  ADD COLUMN sheet_tabs jsonb CHECK (sheet_tabs IS NULL OR jsonb_typeof(sheet_tabs) = 'array'),
  ADD COLUMN hook_key_id text UNIQUE CHECK (hook_key_id IS NULL OR hook_key_id ~ '^[A-Za-z0-9]{12}$'),
  ADD COLUMN hook_hash bytea CHECK (hook_hash IS NULL OR length(hook_hash) = 32),
  ADD COLUMN hook_created_at timestamptz,
  ADD COLUMN hook_created_by text,
  ADD COLUMN change_pending boolean NOT NULL DEFAULT false;

ALTER TABLE connectors
  ALTER COLUMN host DROP NOT NULL,
  ALTER COLUMN port DROP NOT NULL,
  ALTER COLUMN database DROP NOT NULL,
  ALTER COLUMN username DROP NOT NULL,
  ALTER COLUMN password_encrypted DROP NOT NULL;

ALTER TABLE connectors ADD CONSTRAINT connector_kind_fields CHECK (
  (kind = 'postgres' AND host IS NOT NULL AND port IS NOT NULL AND database IS NOT NULL
     AND username IS NOT NULL AND password_encrypted IS NOT NULL AND spreadsheet_id IS NULL)
  OR
  (kind = 'google_sheet' AND spreadsheet_id IS NOT NULL AND sheet_tabs IS NOT NULL
     AND host IS NULL AND password_encrypted IS NULL)
);
ALTER TABLE connectors ADD CONSTRAINT connector_hook_pair CHECK ((hook_key_id IS NULL) = (hook_hash IS NULL));

-- The only thing the data API can do with connectors.
-- Returns 'queued' (a pull was queued), 'coalesced' (a pull is already queued
-- or running; one more will follow it) or 'denied' (unknown or wrong token,
-- disabled connector or product). Runs as the owner; search_path pinned.
CREATE FUNCTION connector_change_ping(p_key_id text, p_hash bytea)
RETURNS TABLE (result text, connector_id uuid, product_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  c record;
  n integer;
BEGIN
  SELECT k.id, k.product_id INTO c
    FROM connectors k JOIN products p ON p.id = k.product_id
   WHERE k.hook_key_id = p_key_id AND k.hook_hash = p_hash
     AND k.kind = 'google_sheet' AND p.disabled_at IS NULL;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'denied'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;
  INSERT INTO connector_runs (connector_id, status, requested_by)
  VALUES (c.id, 'queued', 'sheet-change')
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN
    UPDATE connectors SET change_pending = true WHERE id = c.id;
    RETURN QUERY SELECT 'coalesced'::text, c.id, c.product_id;
  ELSE
    RETURN QUERY SELECT 'queued'::text, c.id, c.product_id;
  END IF;
END
$$;
REVOKE EXECUTE ON FUNCTION connector_change_ping(text, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION connector_change_ping(text, bytea) TO igw_data;

-- The puller clears the flag and queues the follow-up pull.
GRANT UPDATE (change_pending) ON connectors TO igw_puller;
