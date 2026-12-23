-- Who made a manual review: a person, or an agent (with the model it used).
ALTER TABLE manual_reviews ADD COLUMN IF NOT EXISTS checked_by TEXT NOT NULL DEFAULT 'person';
ALTER TABLE manual_reviews ADD COLUMN IF NOT EXISTS model TEXT;
