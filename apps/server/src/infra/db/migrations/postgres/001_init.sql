CREATE TABLE IF NOT EXISTS campaigns (
  campaign_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  blackboard_version INTEGER NOT NULL DEFAULT 1,
  spec_json TEXT NOT NULL,
  blackboard_json TEXT NOT NULL,
  lock_holder_call_id TEXT,
  lock_lease_token TEXT,
  lock_expires_at TIMESTAMPTZ,
  winner_call_id TEXT,
  confirmation_ref TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_campaigns_status ON campaigns (status);

CREATE TABLE IF NOT EXISTS call_checkpoints (
  target_call_id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  target_id TEXT NOT NULL,
  target_name TEXT NOT NULL,
  target_phone TEXT NOT NULL,
  status TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  twilio_call_sid TEXT,
  conference_name TEXT,
  counterparty_type TEXT,
  checkpoint_json TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_call_checkpoints_campaign ON call_checkpoints (campaign_id);
CREATE INDEX IF NOT EXISTS idx_call_checkpoints_twilio_sid ON call_checkpoints (twilio_call_sid);

CREATE TABLE IF NOT EXISTS campaign_events (
  event_id BIGSERIAL PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  UNIQUE (campaign_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_campaign_events_campaign_seq ON campaign_events (campaign_id, seq);

CREATE TABLE IF NOT EXISTS hitl_escalations (
  escalation_id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  fact_key_hash TEXT NOT NULL,
  missing_fact_keys_json TEXT NOT NULL,
  status TEXT NOT NULL,
  user_call_sid TEXT,
  ring_started_at TIMESTAMPTZ,
  resolved_facts_json TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_hitl_open_coalesce
  ON hitl_escalations (campaign_id, fact_key_hash)
  WHERE status IN ('PENDING', 'RINGING', 'SMS_SENT');

CREATE TABLE IF NOT EXISTS hitl_escalation_waiters (
  escalation_id TEXT NOT NULL REFERENCES hitl_escalations(escalation_id) ON DELETE CASCADE,
  target_call_id TEXT NOT NULL REFERENCES call_checkpoints(target_call_id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (escalation_id, target_call_id)
);

CREATE TABLE IF NOT EXISTS scheduled_timers (
  timer_id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  target_call_id TEXT,
  timer_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  fire_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL,
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scheduled_timers_due
  ON scheduled_timers (status, fire_at);

CREATE TABLE IF NOT EXISTS webhook_idempotency (
  idempotency_key TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS caller_id_routes (
  route_id TEXT PRIMARY KEY,
  from_number TEXT NOT NULL,
  to_number TEXT NOT NULL,
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  target_call_id TEXT NOT NULL REFERENCES call_checkpoints(target_call_id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_caller_id_routes_lookup
  ON caller_id_routes (from_number, to_number, expires_at);

CREATE TABLE IF NOT EXISTS suppressions (
  phone_number TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
