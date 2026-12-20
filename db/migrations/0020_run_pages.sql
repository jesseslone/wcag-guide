-- The pages each run checked, so a report can list them. pages only keeps
-- the last run that saw each page.
CREATE TABLE IF NOT EXISTS scan_run_pages (
  scan_run_id UUID NOT NULL REFERENCES scan_runs(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  PRIMARY KEY (scan_run_id, url)
);
