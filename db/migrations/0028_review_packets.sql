-- Pictures and facts for the manual checks, one check on one page each, and
-- what a reviewer saw in them. A verdict is about the pictures, never a
-- result for the whole site.
CREATE TABLE IF NOT EXISTS scan_run_review_packets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scan_run_id UUID NOT NULL REFERENCES scan_runs(id) ON DELETE CASCADE,
  check_id TEXT NOT NULL,
  page_url TEXT NOT NULL,
  position INTEGER NOT NULL,
  facts JSONB NOT NULL DEFAULT '{}'::jsonb,
  not_captured TEXT,
  times_given INTEGER NOT NULL DEFAULT 0,
  retried BOOLEAN NOT NULL DEFAULT false,
  verdict TEXT CHECK (verdict IN ('problem', 'no_problem_seen', 'unclear')),
  reason TEXT,
  model TEXT,
  recorded_by TEXT,
  judged_at TIMESTAMPTZ,
  UNIQUE (scan_run_id, check_id, page_url)
);
CREATE TABLE IF NOT EXISTS scan_run_packet_images (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  packet_id UUID NOT NULL REFERENCES scan_run_review_packets(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  image BYTEA NOT NULL
);
CREATE INDEX IF NOT EXISTS scan_run_packet_images_packet ON scan_run_packet_images (packet_id, position);
