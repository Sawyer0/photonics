CREATE TABLE IF NOT EXISTS user_phone_dial_leases (
  user_phone TEXT PRIMARY KEY,
  escalation_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_phone_dial_leases_campaign
  ON user_phone_dial_leases (campaign_id);

CREATE TABLE IF NOT EXISTS hitl_whisper_context (
  escalation_id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  target_call_id TEXT NOT NULL,
  conference_sid TEXT NOT NULL,
  business_call_sid TEXT NOT NULL,
  user_phone TEXT NOT NULL,
  driver_name TEXT NOT NULL,
  load_id TEXT,
  reason TEXT NOT NULL,
  user_call_sid TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
