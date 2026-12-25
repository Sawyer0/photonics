CREATE TABLE IF NOT EXISTS checkin_rounds (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL UNIQUE,
  milestone TEXT NOT NULL CHECK (milestone IN ('pre_pickup','at_pickup','in_transit','at_delivery')),
  created_at TIMESTAMP NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checkin_rounds_created
  ON checkin_rounds (created_at, id);

DROP INDEX IF EXISTS idx_escalation_queue_target;
ALTER TABLE escalation_queue DROP COLUMN timeout_count;
ALTER TABLE escalation_queue DROP COLUMN target_dispatcher_id;
ALTER TABLE desk_messages DROP COLUMN relay_outcome;
ALTER TABLE dispatchers DROP COLUMN desk_endpoint_id;
ALTER TABLE dispatchers DROP COLUMN cell_endpoint_id;
DROP TABLE IF EXISTS dispatcher_handoffs;
