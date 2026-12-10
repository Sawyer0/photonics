ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS user_pin_hash TEXT;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS failed_pin_attempts INTEGER NOT NULL DEFAULT 0;

ALTER TABLE caller_id_routes DROP CONSTRAINT IF EXISTS caller_id_routes_pkey;
ALTER TABLE caller_id_routes
  ADD COLUMN IF NOT EXISTS route_role TEXT NOT NULL DEFAULT 'COUNTERPARTY';
ALTER TABLE caller_id_routes
  ADD CONSTRAINT caller_id_routes_pkey
  PRIMARY KEY (twilio_number, remote_endpoint, route_role, route_kind);

CREATE INDEX IF NOT EXISTS idx_caller_id_routes_lookup
  ON caller_id_routes (twilio_number, remote_endpoint, expires_at);

CREATE INDEX IF NOT EXISTS idx_caller_id_routes_role_lookup
  ON caller_id_routes (twilio_number, remote_endpoint, route_role, expires_at);
