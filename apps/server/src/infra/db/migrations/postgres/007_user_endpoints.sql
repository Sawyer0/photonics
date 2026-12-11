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
INSERT INTO user_endpoints (id, user_key, kind, address, created_at)
SELECT
  'ue_' || owners.campaign_id,
  'owner',
  CASE WHEN owners.owner_address LIKE 'sip:%' THEN 'sip' ELSE 'phone' END,
  owners.owner_address,
  owners.created_at
FROM (
  SELECT
    campaign_id,
    created_at,
    spec_json::jsonb #>> '{hitl_policy,user_phone}' AS owner_address
  FROM campaigns
) AS owners
WHERE owners.owner_address IS NOT NULL
  AND owners.owner_address <> ''
ON CONFLICT (address) DO NOTHING;
