-- True when the run recorded linked documents and axe's undecided results.
-- Older and failed runs did not, and must not read as "none found".
ALTER TABLE scan_runs ADD COLUMN IF NOT EXISTS details_collected BOOLEAN NOT NULL DEFAULT false;
