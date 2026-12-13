-- The dispatcher an open item is currently aimed at. Re-targeting becomes a
-- conditional update, so its count reflects rows that actually changed.
ALTER TABLE escalation_queue ADD COLUMN IF NOT EXISTS target_dispatcher_id TEXT;

CREATE INDEX IF NOT EXISTS idx_escalation_queue_target
  ON escalation_queue (target_dispatcher_id, state);
