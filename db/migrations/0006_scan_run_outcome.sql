-- Why a run failed or stopped early, and which pages it could not check.
ALTER TABLE scan_runs
  ADD COLUMN IF NOT EXISTS failure_reason TEXT,
  ADD COLUMN IF NOT EXISTS stop_reason TEXT,
  ADD COLUMN IF NOT EXISTS pages_failed JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS pages_skipped_by_robots JSONB NOT NULL DEFAULT '[]'::jsonb;
