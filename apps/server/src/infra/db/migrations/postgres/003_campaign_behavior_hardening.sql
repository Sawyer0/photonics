ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS lock_acquired_at TEXT;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS twilio_from_number TEXT;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS near_misses_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE call_checkpoints ADD COLUMN IF NOT EXISTS caveats_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE suppressions ADD COLUMN IF NOT EXISTS campaign_id TEXT;

DROP INDEX IF EXISTS idx_hitl_open_coalesce;
CREATE UNIQUE INDEX IF NOT EXISTS idx_hitl_open_coalesce
  ON hitl_escalations (campaign_id, fact_key_hash)
  WHERE status IN ('PENDING', 'RINGING', 'SMS_SENT', 'AWAITING_ASYNC_REPLY');
