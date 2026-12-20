-- The last page a running scan checked, so people watching can see where
-- it is.
ALTER TABLE scan_runs ADD COLUMN IF NOT EXISTS last_page_url TEXT;
