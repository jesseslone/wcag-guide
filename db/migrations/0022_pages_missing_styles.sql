-- Pages a run scanned without some of their stylesheets. Their colour
-- contrast results are wrong, so the run says which pages and which sheets.
ALTER TABLE scan_runs ADD COLUMN IF NOT EXISTS pages_missing_styles JSONB NOT NULL DEFAULT '[]'::jsonb;
