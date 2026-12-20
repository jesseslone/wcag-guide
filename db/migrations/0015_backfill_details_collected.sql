-- 0012 marked every earlier run as not having collected details. A run that
-- stored documents or undecided items did collect them.
UPDATE scan_runs sr
SET details_collected = true
WHERE details_collected = false
  AND (EXISTS (SELECT 1 FROM scan_run_documents d WHERE d.scan_run_id = sr.id)
    OR EXISTS (SELECT 1 FROM scan_run_review_items r WHERE r.scan_run_id = sr.id));
