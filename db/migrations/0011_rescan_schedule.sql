-- Rescan a site every N days. NULL means no schedule.
ALTER TABLE scan_targets ADD COLUMN IF NOT EXISTS rescan_every_days INTEGER CHECK (rescan_every_days > 0);
