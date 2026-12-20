-- What each scan run found compared with the target's findings before it, as
-- the worker decided at the time. The run view reads these instead of
-- recomputing a diff against some earlier run.
ALTER TABLE finding_instances
  ADD COLUMN IF NOT EXISTS diff_status TEXT CHECK (diff_status IN ('new', 'persistent'));

CREATE TABLE IF NOT EXISTS scan_run_resolutions (
  scan_run_id UUID NOT NULL REFERENCES scan_runs(id) ON DELETE CASCADE,
  finding_id UUID NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
  PRIMARY KEY (scan_run_id, finding_id)
);
