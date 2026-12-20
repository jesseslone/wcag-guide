-- The scan run behind a scanner's status change, so a confirmed fix can
-- point at the run that confirmed it.
ALTER TABLE status_events ADD COLUMN IF NOT EXISTS scan_run_id UUID REFERENCES scan_runs(id) ON DELETE SET NULL;
