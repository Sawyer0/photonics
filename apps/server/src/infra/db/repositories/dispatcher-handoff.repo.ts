import type { DbClient, DbTransaction } from '../client.js';

export type DispatcherHandoffStatus =
  | 'PENDING'
  | 'REDIRECTED'
  | 'UNCERTAIN'
  | 'STALE'
  | 'FAILED'
  | 'ANSWERED'
  | 'TIMED_OUT'
  | 'CANCELLED';

export interface DispatcherHandoffRow extends Record<string, unknown> {
  readonly handoff_id: string;
  readonly campaign_id: string;
  readonly target_call_id: string;
  readonly business_call_sid: string;
  readonly escalation_reason: string;
  readonly mode: string;
  readonly status: DispatcherHandoffStatus;
  readonly payload_json: string;
  readonly attempt_count: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ClaimHandoffParams {
  readonly handoffId: string;
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly businessCallSid: string;
  readonly escalationReason: string;
  readonly mode: string;
  readonly payloadJson: string;
  readonly nowIso: string;
}

/** Statuses a dispatcher outcome callback may resolve. */
export const UNRESOLVED_HANDOFF_STATUSES: readonly DispatcherHandoffStatus[] = [
  'PENDING',
  'REDIRECTED',
  'UNCERTAIN',
  'STALE',
];

export class DispatcherHandoffRepo {
  public async claim(
    tx: DbTransaction,
    params: ClaimHandoffParams,
  ): Promise<boolean> {
    const result = await tx.execute(
      `INSERT INTO dispatcher_handoffs (
        handoff_id, campaign_id, target_call_id, business_call_sid,
        escalation_reason, mode, status, payload_json, attempt_count,
        created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7, 1, $8, $8)
      ON CONFLICT (handoff_id) DO NOTHING`,
      [
        params.handoffId,
        params.campaignId,
        params.targetCallId,
        params.businessCallSid,
        params.escalationReason,
        params.mode,
        params.payloadJson,
        params.nowIso,
      ],
    );
    return result.rowCount === 1;
  }

  /** Re-opens a proven-failed attempt; only one racer can win the update. */
  public async retryFailed(
    tx: DbTransaction,
    params: { readonly handoffId: string; readonly nowIso: string },
  ): Promise<boolean> {
    const result = await tx.execute(
      `UPDATE dispatcher_handoffs
       SET status = 'PENDING', attempt_count = attempt_count + 1, updated_at = $1
       WHERE handoff_id = $2 AND status IN ('FAILED', 'STALE')`,
      [params.nowIso, params.handoffId],
    );
    return result.rowCount === 1;
  }

  public async markStatus(
    tx: DbTransaction,
    params: {
      readonly handoffId: string;
      readonly from: readonly DispatcherHandoffStatus[];
      readonly to: DispatcherHandoffStatus;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const placeholders = params.from
      .map((_status, index) => `$${index + 4}`)
      .join(', ');
    const result = await tx.execute(
      `UPDATE dispatcher_handoffs
       SET status = $1, updated_at = $2
       WHERE handoff_id = $3 AND status IN (${placeholders})`,
      [params.to, params.nowIso, params.handoffId, ...params.from],
    );
    return result.rowCount === 1;
  }

  /** One racer wins the row; a proven FAILED attempt may be re-opened. */
  public async claimOrRetry(
    tx: DbTransaction,
    params: ClaimHandoffParams,
  ): Promise<boolean> {
    const existing = await this.findById(tx, params.handoffId);
    if (existing === null) {
      return this.claim(tx, params);
    }
    if (existing.status === 'FAILED' || existing.status === 'STALE') {
      return this.retryFailed(tx, {
        handoffId: params.handoffId,
        nowIso: params.nowIso,
      });
    }
    return false;
  }

  /**
   * Marks attempts that stopped moving as STALE so they can be retried or
   * resolved by a late callback. A stale row is never deleted.
   */
  public async markStale(
    tx: DbTransaction,
    params: { readonly nowIso: string; readonly staleBeforeIso: string },
  ): Promise<number> {
    const result = await tx.execute(
      `UPDATE dispatcher_handoffs
       SET status = 'STALE', updated_at = $1
       WHERE status IN ('PENDING', 'UNCERTAIN') AND updated_at <= $2`,
      [params.nowIso, params.staleBeforeIso],
    );
    return result.rowCount;
  }

  public async findById(
    tx: DbTransaction | DbClient,
    handoffId: string,
  ): Promise<DispatcherHandoffRow | null> {
    const rows = await tx.query<DispatcherHandoffRow>(
      'SELECT * FROM dispatcher_handoffs WHERE handoff_id = $1',
      [handoffId],
    );
    return rows[0] ?? null;
  }
}
