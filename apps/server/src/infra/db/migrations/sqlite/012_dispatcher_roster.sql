-- Dispatcher roster and shift windows. Endpoint ids point at user_endpoints so
-- a dispatcher can only ring an address that actually exists.
CREATE TABLE IF NOT EXISTS dispatchers (
  id TEXT PRIMARY KEY,
  user_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  lane_set TEXT NOT NULL DEFAULT '[]',
  desk_endpoint_id TEXT NOT NULL REFERENCES user_endpoints (id),
  cell_endpoint_id TEXT REFERENCES user_endpoints (id),
  active_call_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dispatchers_user_key
  ON dispatchers (user_key);
CREATE INDEX IF NOT EXISTS idx_dispatchers_active_call
  ON dispatchers (active_call_id);

-- One row per shift window. The current window decides who is on the desk.
CREATE TABLE IF NOT EXISTS dispatcher_shifts (
  id TEXT PRIMARY KEY,
  dispatcher_id TEXT NOT NULL REFERENCES dispatchers (id) ON DELETE CASCADE,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('ON_SHIFT', 'OFF_SHIFT', 'BREAK')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dispatcher_shifts_window
  ON dispatcher_shifts (dispatcher_id, state, starts_at, ends_at);

-- Drivers are keyed by normalized E.164 so inbound caller ID resolves exactly.
CREATE TABLE IF NOT EXISTS drivers (
  id TEXT PRIMARY KEY,
  phone_e164 TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  carrier TEXT,
  load_id TEXT,
  lane TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drivers_load
  ON drivers (load_id);
