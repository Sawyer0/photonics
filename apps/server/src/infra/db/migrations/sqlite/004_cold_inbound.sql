ALTER TABLE campaigns ADD COLUMN user_pin_hash TEXT;
ALTER TABLE campaigns ADD COLUMN failed_pin_attempts INTEGER NOT NULL DEFAULT 0;

CREATE TABLE caller_id_routes_next (
  twilio_number TEXT NOT NULL,
  remote_endpoint TEXT NOT NULL,
  route_role TEXT NOT NULL DEFAULT 'COUNTERPARTY',
  route_kind TEXT NOT NULL,
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  target_call_id TEXT NOT NULL REFERENCES call_checkpoints(target_call_id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (twilio_number, remote_endpoint, route_role, route_kind)
);

INSERT INTO caller_id_routes_next (
  twilio_number, remote_endpoint, route_role, route_kind,
  campaign_id, target_call_id, expires_at, created_at
)
SELECT
  twilio_number, remote_endpoint, 'COUNTERPARTY', route_kind,
  campaign_id, target_call_id, expires_at, created_at
FROM caller_id_routes;

DROP TABLE caller_id_routes;
ALTER TABLE caller_id_routes_next RENAME TO caller_id_routes;

CREATE INDEX IF NOT EXISTS idx_caller_id_routes_lookup
  ON caller_id_routes (twilio_number, remote_endpoint, expires_at);

CREATE INDEX IF NOT EXISTS idx_caller_id_routes_role_lookup
  ON caller_id_routes (twilio_number, remote_endpoint, route_role, expires_at);
