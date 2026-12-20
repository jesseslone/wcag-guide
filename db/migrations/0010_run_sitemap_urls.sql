-- How many of a run's queued pages came from the site's sitemaps.
ALTER TABLE scan_runs ADD COLUMN IF NOT EXISTS sitemap_urls INTEGER NOT NULL DEFAULT 0;
