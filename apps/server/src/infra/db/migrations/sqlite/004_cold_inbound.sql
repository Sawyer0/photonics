ALTER TABLE campaigns ADD COLUMN pin_hash TEXT;
ALTER TABLE campaigns ADD COLUMN pin_failed_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE campaigns ADD COLUMN pin_locked_at TEXT;
