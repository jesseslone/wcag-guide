-- The elements a result for an undecided rule covered when it was recorded,
-- as "page_url selector" keys. A later scan that lists others needs a recheck.
ALTER TABLE manual_reviews ADD COLUMN IF NOT EXISTS covers JSONB;
