-- One row per escalation, never one per dial attempt. Ordering is a query over
-- severity then arrival, so it cannot go stale.
CREATE TABLE IF NOT EXISTS escalation_queue (
  id TEXT PRIMARY KEY,
  call_id TEXT NOT NULL,
  load_id TEXT,
  driver_id TEXT,
  reason TEXT NOT NULL,
  summary TEXT,
  severity TEXT NOT NULL CHECK (severity IN ('RED', 'AMBER')),
  state TEXT NOT NULL CHECK (state IN ('QUEUED', 'CLAIMED', 'CLOSED')),
  arrived_at TEXT NOT NULL,
  claimed_by TEXT,
  claimed_at TEXT,
  timeout_count INTEGER NOT NULL DEFAULT 0,
  closed_at TEXT,
  handled_seconds INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_escalation_queue_order
  ON escalation_queue (state, severity, arrived_at);
CREATE INDEX IF NOT EXISTS idx_escalation_queue_claim
  ON escalation_queue (claimed_by, state);
CREATE INDEX IF NOT EXISTS idx_escalation_queue_call
  ON escalation_queue (call_id);
