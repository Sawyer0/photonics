-- The decision record for a queue item: agent context and dispatcher rulings,
-- never a transcript dump.
CREATE TABLE IF NOT EXISTS desk_messages (
  id TEXT PRIMARY KEY,
  queue_item_id TEXT NOT NULL REFERENCES escalation_queue (id) ON DELETE CASCADE,
  author TEXT NOT NULL CHECK (author IN ('AGENT', 'DISPATCHER')),
  body TEXT NOT NULL,
  relay_outcome TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_desk_messages_item
  ON desk_messages (queue_item_id, created_at);
