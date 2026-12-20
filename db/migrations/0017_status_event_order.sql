-- The order events were written in, to break ties between events with the
-- same changed_at (one request can write two, and clocks are coarse).
ALTER TABLE status_events ADD COLUMN IF NOT EXISTS seq BIGSERIAL;
