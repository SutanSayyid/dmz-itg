-- Phase 4: "Run now" queues a run for the puller; TLS choice per connector.
-- The puller (on-prem, outbound only, ADR-0005) picks queued and scheduled runs up.

ALTER TABLE connectors ADD COLUMN ssl boolean NOT NULL DEFAULT true;

ALTER TABLE connector_runs DROP CONSTRAINT connector_runs_status_check;
ALTER TABLE connector_runs ADD CONSTRAINT connector_runs_status_check
  CHECK (status IN ('queued', 'running', 'succeeded', 'failed'));
ALTER TABLE connector_runs ALTER COLUMN status SET DEFAULT 'queued';
ALTER TABLE connector_runs ADD COLUMN requested_by text NOT NULL DEFAULT 'schedule';
ALTER TABLE connector_runs ADD COLUMN tables_copied jsonb NOT NULL DEFAULT '[]'::jsonb;

-- At most one queued or running run per connector.
CREATE UNIQUE INDEX connector_runs_one_active ON connector_runs (connector_id) WHERE status IN ('queued', 'running');

-- admin-api queues runs; the puller claims and finishes them.
GRANT INSERT ON connector_runs TO igw_admin;
GRANT SELECT ON products TO igw_puller;
