-- What a person found when checking something axe cannot: a manual check
-- ("check:keyboard"), a linked document ("document:<url>") or an undecided
-- rule ("undecided:<rule>"). One current result per site and subject.
CREATE TABLE IF NOT EXISTS manual_reviews (
  scan_target_id UUID NOT NULL REFERENCES scan_targets(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('passes', 'fails', 'not_applicable')),
  note TEXT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (scan_target_id, subject)
);
