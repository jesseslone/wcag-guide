-- A person can cancel a scan. A queued scan is cancelled at once; a running
-- one records the request and the worker stops it between pages.
ALTER TABLE scan_runs DROP CONSTRAINT IF EXISTS scan_runs_state_check;
ALTER TABLE scan_runs ADD CONSTRAINT scan_runs_state_check
  CHECK (state IN ('queued', 'running', 'completed', 'failed', 'cancelled'));
ALTER TABLE worker_jobs DROP CONSTRAINT IF EXISTS worker_jobs_state_check;
ALTER TABLE worker_jobs ADD CONSTRAINT worker_jobs_state_check
  CHECK (state IN ('queued', 'running', 'completed', 'failed', 'cancelled'));
ALTER TABLE scan_runs ADD COLUMN IF NOT EXISTS cancel_requested_at TIMESTAMPTZ;
