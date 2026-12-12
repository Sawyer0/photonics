-- Explicit per-dispatcher endpoint preference. With no row the legacy
-- phone-first ordering is preserved, so nothing changes silently.
CREATE TABLE IF NOT EXISTS user_endpoint_preferences (
  user_key TEXT PRIMARY KEY,
  primary_endpoint_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_endpoint_preferences_endpoint
  ON user_endpoint_preferences (primary_endpoint_id);
