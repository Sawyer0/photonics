import {
  EscalationQueueStateSchema,
  EscalationSeveritySchema,
} from "@swarm-voice/contracts";
import { z } from "zod";
import type { DbTransaction } from "../client.js";

const QueueRowSchema = z.object({
  id: z.string(),
  call_id: z.string(),
  campaign_id: z.string().nullable(),
  load_id: z.string().nullable(),
  driver_id: z.string().nullable(),
  reason: z.string(),
  summary: z.string().nullable(),
  severity: EscalationSeveritySchema,
  state: EscalationQueueStateSchema,
  arrived_at: z.string(),
  claimed_by: z.string().nullable(),
  claimed_at: z.string().nullable(),
  target_dispatcher_id: z.string().nullable(),
  timeout_count: z.coerce.number().int().nonnegative(),
  closed_at: z.string().nullable(),
  handled_seconds: z.coerce.number().int().nonnegative().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export interface QueueRecord {
  readonly id: string;
  readonly call_id: string;
  readonly campaign_id: string | null;
  readonly load_id: string | null;
  readonly driver_id: string | null;
  readonly reason: string;
  readonly summary: string | null;
  readonly severity: "RED" | "AMBER";
  readonly state: "QUEUED" | "CLAIMED" | "CLOSED";
  readonly arrived_at: string;
  readonly claimed_by: string | null;
  readonly claimed_at: string | null;
  readonly target_dispatcher_id: string | null;
  readonly timeout_count: number;
  readonly closed_at: string | null;
  readonly handled_seconds: number | null;
  readonly created_at: string;
  readonly updated_at: string;
}

function toQueueRecord(row: Record<string, unknown>): QueueRecord {
  return QueueRowSchema.parse(row);
}

export interface EnqueueParams {
  readonly id: string;
  readonly callId: string;
  readonly campaignId?: string | null;
  readonly loadId: string | null;
  readonly driverId: string | null;
  readonly reason: string;
  readonly summary: string | null;
  readonly severity: "RED" | "AMBER";
  readonly arrivedAt: string;
  readonly nowIso: string;
}

/**
 * The shared escalation queue. The queue row owns the lifecycle; handoff
 * attempts hang off it, so "one ringer per item" is one conditional update.
 */
export class EscalationQueueRepo {
  public async enqueue(
    tx: DbTransaction,
    params: EnqueueParams,
  ): Promise<boolean> {
    const result = await tx.execute(
      `INSERT INTO escalation_queue (
         id, call_id, load_id, driver_id, reason, summary, severity, state,
         arrived_at, claimed_by, claimed_at, timeout_count, closed_at,
         handled_seconds, created_at, updated_at, campaign_id,
         target_dispatcher_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'QUEUED', $8, NULL, NULL, 0, NULL,
         NULL, $9, $9, $10, NULL)
       ON CONFLICT (id) DO NOTHING`,
      [
        params.id,
        params.callId,
        params.loadId,
        params.driverId,
        params.reason,
        params.summary,
        params.severity,
        params.arrivedAt,
        params.nowIso,
        params.campaignId ?? null,
      ],
    );
    return result.rowCount === 1;
  }

  public async findById(
    tx: DbTransaction,
    itemId: string,
  ): Promise<QueueRecord | null> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT * FROM escalation_queue WHERE id = $1`,
      [itemId],
    );
    const row = rows[0];
    return row === undefined ? null : toQueueRecord(row);
  }

  /** Open items ordered by severity then arrival; ordering is the query. */
  public async listOpenOrdered(
    tx: DbTransaction,
  ): Promise<readonly QueueRecord[]> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT * FROM escalation_queue
       WHERE state <> 'CLOSED'
       ORDER BY CASE severity WHEN 'RED' THEN 0 ELSE 1 END,
                arrived_at ASC, id ASC`,
    );
    return rows.map(toQueueRecord);
  }

  /** The escalation currently open for a driver call, if any. */
  public async findLatestOpenByCallId(
    tx: DbTransaction,
    callId: string,
  ): Promise<QueueRecord | null> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT * FROM escalation_queue
       WHERE call_id = $1 AND state <> 'CLOSED'
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [callId],
    );
    const row = rows[0];
    return row === undefined ? null : toQueueRecord(row);
  }

  /** A dial that never reached a dispatcher still earns a timeout mark. */
  public async markQueuedTimeout(
    tx: DbTransaction,
    params: { readonly itemId: string; readonly nowIso: string },
  ): Promise<boolean> {
    const result = await tx.execute(
      `UPDATE escalation_queue
       SET timeout_count = timeout_count + 1, updated_at = $1
       WHERE id = $2 AND state = 'QUEUED'`,
      [params.nowIso, params.itemId],
    );
    return result.rowCount === 1;
  }

  /** Exactly one claimer wins; a claimed item is no longer claimable. */
  public async claim(
    tx: DbTransaction,
    params: {
      readonly itemId: string;
      readonly dispatcherId: string;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const result = await tx.execute(
      `UPDATE escalation_queue
       SET state = 'CLAIMED', claimed_by = $1, claimed_at = $2,
           target_dispatcher_id = $1, updated_at = $2
       WHERE id = $3 AND state = 'QUEUED'`,
      [params.dispatcherId, params.nowIso, params.itemId],
    );
    return result.rowCount === 1;
  }

  /** Puts a claim back without touching its arrival time or timeout mark. */
  public async release(
    tx: DbTransaction,
    params: {
      readonly itemId: string;
      readonly dispatcherId: string;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const result = await tx.execute(
      `UPDATE escalation_queue
       SET state = 'QUEUED', claimed_by = NULL, claimed_at = NULL,
           target_dispatcher_id = NULL, updated_at = $1
       WHERE id = $2 AND state = 'CLAIMED' AND claimed_by = $3`,
      [params.nowIso, params.itemId, params.dispatcherId],
    );
    return result.rowCount === 1;
  }

  /** An unanswered dial returns to QUEUED, keeps arrived_at, marks the timeout. */
  public async timeoutRequeue(
    tx: DbTransaction,
    params: { readonly itemId: string; readonly nowIso: string },
  ): Promise<boolean> {
    const result = await tx.execute(
      `UPDATE escalation_queue
       SET state = 'QUEUED', claimed_by = NULL, claimed_at = NULL,
           target_dispatcher_id = NULL,
           timeout_count = timeout_count + 1, updated_at = $1
       WHERE id = $2 AND state = 'CLAIMED'`,
      [params.nowIso, params.itemId],
    );
    return result.rowCount === 1;
  }

  /** Closes an item and records the handle time used by the wait estimate. */
  public async close(
    tx: DbTransaction,
    params: {
      readonly itemId: string;
      readonly nowIso: string;
      readonly handledSeconds: number;
    },
  ): Promise<boolean> {
    const result = await tx.execute(
      `UPDATE escalation_queue
       SET state = 'CLOSED', closed_at = $1, handled_seconds = $2, updated_at = $1
       WHERE id = $3 AND state IN ('QUEUED', 'CLAIMED')`,
      [params.nowIso, params.handledSeconds, params.itemId],
    );
    return result.rowCount === 1;
  }

  public async listClaimedBy(
    tx: DbTransaction,
    dispatcherId: string,
  ): Promise<readonly QueueRecord[]> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT * FROM escalation_queue
       WHERE claimed_by = $1 AND state = 'CLAIMED'
       ORDER BY arrived_at ASC, id ASC`,
      [dispatcherId],
    );
    return rows.map(toQueueRecord);
  }

  /** Releases claims that stopped moving so the next dispatcher can take them. */
  public async reapStaleClaims(
    tx: DbTransaction,
    params: { readonly claimedBeforeIso: string; readonly nowIso: string },
  ): Promise<number> {
    const result = await tx.execute(
      `UPDATE escalation_queue
       SET state = 'QUEUED', claimed_by = NULL, claimed_at = NULL,
           target_dispatcher_id = NULL, updated_at = $1
       WHERE state = 'CLAIMED' AND claimed_at <= $2`,
      [params.nowIso, params.claimedBeforeIso],
    );
    return result.rowCount;
  }

  /**
   * Aims every open item at a dispatcher and returns the number that actually
   * changed. Selective re-targeting later would still report the true count.
   */
  public async retargetOpenItems(
    tx: DbTransaction,
    params: { readonly dispatcherId: string; readonly nowIso: string },
  ): Promise<number> {
    const result = await tx.execute(
      `UPDATE escalation_queue
       SET target_dispatcher_id = $1, updated_at = $2
       WHERE state <> 'CLOSED'
         AND (target_dispatcher_id IS NULL OR target_dispatcher_id <> $1)`,
      [params.dispatcherId, params.nowIso],
    );
    return result.rowCount;
  }

  /** Average handle time of closed items, or null when there is no history. */
  public async averageHandleSeconds(
    tx: DbTransaction,
  ): Promise<number | null> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT SUM(handled_seconds) AS total, COUNT(*) AS closed_count
       FROM escalation_queue
       WHERE state = 'CLOSED' AND handled_seconds IS NOT NULL`,
    );
    const row = z
      .object({
        total: z.coerce.number().nullable(),
        closed_count: z.coerce.number(),
      })
      .parse(rows[0] ?? { total: null, closed_count: 0 });
    if (row.total === null || row.closed_count === 0) {
      return null;
    }
    return Math.round(row.total / row.closed_count);
  }
}
