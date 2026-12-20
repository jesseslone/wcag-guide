-- What a review item is: undecided (axe could not decide), advisory (a
-- best-practice rule outside the profile) or keyboard (the Tab check).
ALTER TABLE scan_run_review_items ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'undecided';

-- Problems an agent or a person found that the scanner did not, tracked
-- until someone marks them fixed.
CREATE TABLE IF NOT EXISTS reported_issues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scan_target_id UUID NOT NULL REFERENCES scan_targets(id) ON DELETE CASCADE,
  page_url TEXT NOT NULL,
  selector TEXT,
  criterion TEXT NOT NULL,
  description TEXT NOT NULL,
  reported_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fixed', 'not_an_issue')),
  note TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reported_issues_target ON reported_issues (scan_target_id, status);
