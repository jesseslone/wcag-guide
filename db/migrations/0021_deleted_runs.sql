-- A record of each deleted scan run: which run, and who deleted it when.
-- Deleting removes evidence, so the report lists these.
CREATE TABLE IF NOT EXISTS deleted_scan_runs (
  scan_target_id UUID NOT NULL REFERENCES scan_targets(id) ON DELETE CASCADE,
  scan_run_id UUID NOT NULL,
  mode TEXT NOT NULL,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  deleted_by TEXT NOT NULL,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (scan_run_id)
);
