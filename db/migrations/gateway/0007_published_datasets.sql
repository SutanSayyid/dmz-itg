-- Phase 6b (ADR-0012): admins publish pulled landing tables as datasets.
--
-- landing_tables: what the puller last loaded into landing (written by the
-- puller), so admin-api can offer tables and columns without any access to
-- the landing database.
-- datasets.kind: 'curated' (defined in code, as before) or 'published'
-- (chosen by an admin: source landing table + the columns to expose).
-- published.rows: the published rows, one JSON object per row, refreshed by
-- the puller after each successful pull. One shared table, so no table is
-- ever created at runtime.

CREATE TABLE landing_tables (
  landing_table text PRIMARY KEY CHECK (landing_table ~ '^[a-z][a-z0-9_]{0,62}$'),
  product_id    uuid NOT NULL REFERENCES products (id),
  connector_id  uuid NOT NULL REFERENCES connectors (id),
  source_table  text NOT NULL,
  columns       jsonb NOT NULL CHECK (jsonb_typeof(columns) = 'array'),
  row_count     integer NOT NULL CHECK (row_count >= 0),
  run_id        uuid NOT NULL,
  loaded_at     timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE datasets
  ADD COLUMN kind text NOT NULL DEFAULT 'curated' CHECK (kind IN ('curated', 'published')),
  ADD COLUMN source_landing_table text REFERENCES landing_tables (landing_table),
  ADD COLUMN column_kinds jsonb CHECK (column_kinds IS NULL OR jsonb_typeof(column_kinds) = 'array'),
  ADD COLUMN created_by text,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT published_needs_source
    CHECK (kind = 'curated' OR (source_landing_table IS NOT NULL AND column_kinds IS NOT NULL AND created_by IS NOT NULL));

CREATE SCHEMA published;
REVOKE ALL ON SCHEMA published FROM PUBLIC;

CREATE TABLE published.rows (
  dataset text   NOT NULL REFERENCES datasets (name) ON DELETE CASCADE,
  row_id  bigint NOT NULL,
  data    jsonb  NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  PRIMARY KEY (dataset, row_id)
);
REVOKE ALL ON published.rows FROM PUBLIC;

-- admin-api: read the landing catalog, publish and unpublish (insert/delete datasets rows of kind published).
GRANT SELECT ON landing_tables TO igw_admin;
GRANT INSERT, DELETE ON datasets TO igw_admin;
-- puller: keep the catalog current and refresh published rows.
GRANT SELECT, INSERT, UPDATE ON landing_tables TO igw_puller;
GRANT SELECT ON datasets TO igw_puller;
GRANT USAGE ON SCHEMA published TO igw_puller;
GRANT SELECT, INSERT, DELETE ON published.rows TO igw_puller;
-- data-api and Explore: read only.
GRANT USAGE ON SCHEMA published TO igw_data, igw_explorer;
GRANT SELECT ON published.rows TO igw_data, igw_explorer;

-- Only published datasets may be deleted (curated ones come from reviewed migrations).
CREATE FUNCTION datasets_only_published_deletable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.kind <> 'published' THEN
    RAISE EXCEPTION 'dataset % is curated and cannot be removed here', OLD.name USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END
$$;
REVOKE EXECUTE ON FUNCTION datasets_only_published_deletable() FROM PUBLIC;
CREATE TRIGGER datasets_only_published_deletable
  BEFORE DELETE ON datasets
  FOR EACH ROW EXECUTE FUNCTION datasets_only_published_deletable();
