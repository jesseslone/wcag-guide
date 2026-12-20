-- Results axe could not decide on its own, kept per run for a person to
-- check. They are not findings: they do not open, resolve or count.
CREATE TABLE IF NOT EXISTS scan_run_review_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scan_run_id UUID NOT NULL REFERENCES scan_runs(id) ON DELETE CASCADE,
  page_url TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  impact TEXT,
  selector TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  rule_help TEXT NOT NULL DEFAULT '',
  rule_tags JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_review_items_run_rule ON scan_run_review_items (scan_run_id, rule_id);
