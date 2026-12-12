-- Durable dispatcher handoff attempts. Each row is the idempotency record:
-- a retry may only proceed when the previous attempt is proven FAILED, and an
-- ambiguous redirect stays UNCERTAIN until the Studio callback resolves it.
CREATE TABLE IF NOT EXISTS dispatcher_handoffs (
  handoff_id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  target_call_id TEXT NOT NULL,
  business_call_sid TEXT NOT NULL,
  escalation_reason TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dispatcher_handoffs_campaign
  ON dispatcher_handoffs (campaign_id, status);

CREATE INDEX IF NOT EXISTS idx_dispatcher_handoffs_call
  ON dispatcher_handoffs (target_call_id);
