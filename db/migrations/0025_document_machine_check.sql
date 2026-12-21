-- What veraPDF found when it checked a linked PDF against PDF/UA-1: passed,
-- failed (with findings on the document) or not_checked, and a note for the
-- person who still reviews it. NULL for files no machine checks, such as
-- Office files.
ALTER TABLE scan_run_documents ADD COLUMN IF NOT EXISTS machine_check JSONB;
