-- The queue item remembers which campaign it belongs to so a desk callback
-- can schedule a real timer instead of only leaving a note.
ALTER TABLE escalation_queue ADD COLUMN IF NOT EXISTS campaign_id TEXT;

CREATE INDEX IF NOT EXISTS idx_escalation_queue_campaign
  ON escalation_queue (campaign_id, state);
