-- Additive durable coordination schema: command inbox, campaign worker leases,
-- effect outbox, timer claim fencing, and campaign-level HITL dial leases.

CREATE TABLE IF NOT EXISTS campaign_commands (
  command_id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  command_type TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  request_hash TEXT NOT NULL,
  input_json TEXT NOT NULL,
  campaign_seq INTEGER NOT NULL,
  status TEXT NOT NULL,
  worker_token TEXT,
  lease_expires_at TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  result_json TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE (campaign_id, campaign_seq)
);

CREATE INDEX IF NOT EXISTS idx_campaign_commands_claim
  ON campaign_commands (status, campaign_id, campaign_seq);

CREATE TABLE IF NOT EXISTS campaign_leases (
  campaign_id TEXT PRIMARY KEY,
  owner_token TEXT NOT NULL,
  fencing_token INTEGER NOT NULL DEFAULT 1,
  lease_expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS effect_outbox (
  effect_id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  target_call_id TEXT,
  command_id TEXT,
  effect_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL,
  claim_token TEXT,
  claim_expires_at TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  provider_ref TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  dispatched_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_effect_outbox_pending
  ON effect_outbox (status, claim_expires_at, created_at);

CREATE INDEX IF NOT EXISTS idx_effect_outbox_campaign
  ON effect_outbox (campaign_id, status);

ALTER TABLE scheduled_timers ADD COLUMN claim_token TEXT;
ALTER TABLE scheduled_timers ADD COLUMN claim_expires_at TEXT;

CREATE INDEX IF NOT EXISTS idx_scheduled_timers_claim_expires
  ON scheduled_timers (status, claim_expires_at);

ALTER TABLE campaigns ADD COLUMN active_hitl_call_sid TEXT;
ALTER TABLE campaigns ADD COLUMN hitl_dial_lease_token TEXT;
ALTER TABLE campaigns ADD COLUMN hitl_dial_expires_at TEXT;
