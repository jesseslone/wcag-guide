-- Links on the site that lead to a page answering 404 or 410, with the
-- pages that carry each link.
ALTER TABLE scan_runs ADD COLUMN IF NOT EXISTS broken_links JSONB NOT NULL DEFAULT '[]'::jsonb;
