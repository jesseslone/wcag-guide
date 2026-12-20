-- PDFs and Office files a run found linked from the pages it checked. Axe
-- cannot check them; Title II still covers them.
CREATE TABLE IF NOT EXISTS scan_run_documents (
  scan_run_id UUID NOT NULL REFERENCES scan_runs(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  type TEXT NOT NULL,
  linked_from JSONB NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (scan_run_id, url)
);
