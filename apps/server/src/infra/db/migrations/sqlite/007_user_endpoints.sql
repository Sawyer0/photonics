-- Dispatcher endpoints reachable over the PSTN or a SIP softphone.
CREATE TABLE IF NOT EXISTS user_endpoints (
  id TEXT PRIMARY KEY,
  user_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('phone', 'sip')),
  address TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_endpoints_address
  ON user_endpoints (address);
CREATE INDEX IF NOT EXISTS idx_user_endpoints_user_key
  ON user_endpoints (user_key);

-- Backfill the single owner phone that used to live in hitl_policy.user_phone.
INSERT OR IGNORE INTO user_endpoints (id, user_key, kind, address, created_at)
SELECT
  'ue_' || campaign_id,
  'owner',
  CASE
    WHEN json_extract(spec_json, '$.hitl_policy.user_phone') LIKE 'sip:%' THEN 'sip'
    ELSE 'phone'
  END,
  json_extract(spec_json, '$.hitl_policy.user_phone'),
  created_at
FROM campaigns
WHERE json_extract(spec_json, '$.hitl_policy.user_phone') IS NOT NULL
  AND json_extract(spec_json, '$.hitl_policy.user_phone') <> '';
