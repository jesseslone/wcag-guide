-- Set by the worker while an attended scan is paused waiting for a person
-- (for example a site check to clear in the live browser); NULL otherwise.
ALTER TABLE scan_runs ADD COLUMN IF NOT EXISTS attention TEXT;
