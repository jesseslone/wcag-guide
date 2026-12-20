-- Pictures of problems, for checking fixes by eye, and the text each page
-- showed, for spotting text a fix made disappear.
CREATE TABLE IF NOT EXISTS scan_run_evidence (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scan_run_id UUID NOT NULL REFERENCES scan_runs(id) ON DELETE CASCADE,
  cause_key TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  page_url TEXT NOT NULL,
  selector TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL CHECK (state IN ('present', 'absent')),
  image BYTEA,
  width INTEGER,
  height INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scan_run_evidence_cause ON scan_run_evidence (cause_key);

ALTER TABLE scan_run_pages ADD COLUMN IF NOT EXISTS visible_text TEXT;
ALTER TABLE scan_runs ADD COLUMN IF NOT EXISTS pages_lost_text JSONB NOT NULL DEFAULT '[]'::jsonb;
