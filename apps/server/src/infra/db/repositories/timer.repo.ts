import { randomUUID } from "node:crypto";
import type { DbClient, DbTransaction } from "../client.js";

export interface ScheduledTimerRow extends Record<string, unknown> {
  readonly timer_id: string;
  readonly campaign_id: string;
  readonly target_call_id: string | null;
  readonly timer_type: string;
  readonly payload_json: string;
  readonly fire_at: string;
  readonly status: string;
  readonly claimed_at: string | null;
  readonly claim_token?: string | null;
  readonly claim_expires_at?: string | null;
  readonly created_at: string;
}

export class TimerRepo {
  public async schedule(tx: DbTransaction, row: ScheduledTimerRow): Promise<void> {
    await tx.execute(
      `INSERT INTO scheduled_timers (
        timer_id, campaign_id, target_call_id, timer_type, payload_json,
        fire_at, status, claimed_at, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        row.timer_id,
        row.campaign_id,
        row.target_call_id,
        row.timer_type,
        row.payload_json,
        row.fire_at,
        row.status,
        row.claimed_at,
        row.created_at,
      ],
    );
  }

  public async claimDueTimers(
    db: DbClient,
    nowIso: string,
    claimExpiresAtIso: string,
    limit: number = 20,
  ): Promise<readonly ScheduledTimerRow[]> {
    return db.transaction(async (tx) => {
      const lockClause = tx.dialect === "postgres" ? " FOR UPDATE SKIP LOCKED" : "";
      const due = await tx.query<ScheduledTimerRow>(
        `SELECT * FROM scheduled_timers
         WHERE fire_at <= $1
           AND (
             status = 'PENDING'
             OR (status = 'CLAIMED' AND (claim_expires_at IS NULL OR claim_expires_at <= $1))
           )
         ORDER BY fire_at ASC
         LIMIT $2${lockClause}`,
        [nowIso, limit],
      );
      if (due.length === 0) {
        return [];
      }
      const claimToken = randomUUID();
      const placeholders = due.map((_, idx) => `$${idx + 4}`).join(", ");
      const ids = due.map((row) => row.timer_id);
      await tx.execute(
        `UPDATE scheduled_timers
         SET status = 'CLAIMED',
             claimed_at = $1,
             claim_token = $2,
             claim_expires_at = $3
         WHERE timer_id IN (${placeholders})`,
        [nowIso, claimToken, claimExpiresAtIso, ...ids],
      );
      return due.map((row) => ({
        ...row,
        status: "CLAIMED",
        claimed_at: nowIso,
        claim_token: claimToken,
        claim_expires_at: claimExpiresAtIso,
      }));
    });
  }

  public async markFired(
    tx: DbTransaction,
    timerId: string,
    claimToken?: string,
  ): Promise<boolean> {
    if (claimToken !== undefined) {
      const res = await tx.execute(
        `UPDATE scheduled_timers
         SET status = 'FIRED'
         WHERE timer_id = $1 AND status = 'CLAIMED' AND claim_token = $2`,
        [timerId, claimToken],
      );
      return res.rowCount > 0;
    }
    const res = await tx.execute(
      "UPDATE scheduled_timers SET status = 'FIRED' WHERE timer_id = $1",
      [timerId],
    );
    return res.rowCount > 0;
  }

  public async releaseClaim(
    tx: DbTransaction,
    timerId: string,
    claimToken?: string,
  ): Promise<boolean> {
    if (claimToken !== undefined) {
      const res = await tx.execute(
        `UPDATE scheduled_timers
         SET status = 'PENDING',
             claimed_at = NULL,
             claim_token = NULL,
             claim_expires_at = NULL
         WHERE timer_id = $1 AND status = 'CLAIMED' AND claim_token = $2`,
        [timerId, claimToken],
      );
      return res.rowCount > 0;
    }
    const res = await tx.execute(
      `UPDATE scheduled_timers
       SET status = 'PENDING',
           claimed_at = NULL,
           claim_token = NULL,
           claim_expires_at = NULL
       WHERE timer_id = $1 AND status = 'CLAIMED'`,
      [timerId],
    );
    return res.rowCount > 0;
  }

  public async cancelByCampaign(tx: DbTransaction, campaignId: string): Promise<void> {
    await tx.execute(
      `UPDATE scheduled_timers
       SET status = 'CANCELLED'
       WHERE campaign_id = $1 AND status IN ('PENDING', 'CLAIMED')`,
      [campaignId],
    );
  }

  public async cancelByType(
    tx: DbTransaction,
    campaignId: string,
    timerType: string,
  ): Promise<void> {
    await tx.execute(
      `UPDATE scheduled_timers
       SET status = 'CANCELLED'
       WHERE campaign_id = $1 AND timer_type = $2 AND status IN ('PENDING', 'CLAIMED')`,
      [campaignId, timerType],
    );
  }

  public async cancelByCall(tx: DbTransaction, targetCallId: string): Promise<void> {
    await tx.execute(
      `UPDATE scheduled_timers
       SET status = 'CANCELLED'
       WHERE target_call_id = $1 AND status IN ('PENDING', 'CLAIMED')`,
      [targetCallId],
    );
  }

  public async cancelByCallAndType(
    tx: DbTransaction,
    targetCallId: string,
    timerType: string,
  ): Promise<void> {
    await tx.execute(
      `UPDATE scheduled_timers
       SET status = 'CANCELLED'
       WHERE target_call_id = $1
         AND timer_type = $2
         AND status IN ('PENDING', 'CLAIMED')`,
      [targetCallId, timerType],
    );
  }
}
