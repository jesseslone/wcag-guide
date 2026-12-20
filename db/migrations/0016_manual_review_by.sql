-- Who recorded a manual result. Free text: the app has no accounts, so a
-- person gives their name in the dashboard.
ALTER TABLE manual_reviews ADD COLUMN IF NOT EXISTS recorded_by TEXT;
