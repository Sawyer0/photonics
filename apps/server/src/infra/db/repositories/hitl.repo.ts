import type { DbTransaction } from "../client.js";

export interface HitlEscalationRow extends Record<string, unknown> {
  readonly escalation_id: string;
  readonly campaign_id: string;
  readonly fact_key_hash: string;
  readonly missing_fact_keys_json: string;
  readonly status: string;
  readonly user_call_sid: string | null;
  readonly ring_started_at: string | null;
  readonly resolved_facts_json: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface HitlWaiterRow extends Record<string, unknown> {
  readonly escalation_id: string;
  readonly target_call_id: string;
  readonly created_at: string;
}

export class HitlRepo {
  public async findOrCreateOpen(
    tx: DbTransaction,
    params: {
      readonly escalationId: string;
      readonly campaignId: string;
      readonly factKeyHash: string;
      readonly missingFactKeysJson: string;
      readonly targetCallId: string;
      readonly nowIso: string;
    },
  ): Promise<{ readonly escalation: HitlEscalationRow; readonly created: boolean }> {
    const existing = await tx.query<HitlEscalationRow>(
      `SELECT * FROM hitl_escalations
       WHERE campaign_id = $1 AND fact_key_hash = $2
         AND status IN ('PENDING', 'RINGING', 'SMS_SENT')`,
      [params.campaignId, params.factKeyHash],
    );
    const found = existing[0];
    if (found) {
      await tx.execute(
        `INSERT INTO hitl_escalation_waiters (escalation_id, target_call_id, created_at)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [found.escalation_id, params.targetCallId, params.nowIso],
      );
      return { escalation: found, created: false };
    }

    await tx.execute(
      `INSERT INTO hitl_escalations (
        escalation_id, campaign_id, fact_key_hash, missing_fact_keys_json,
        status, user_call_sid, ring_started_at, resolved_facts_json, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, 'PENDING', NULL, NULL, NULL, $5, $5)`,
      [
        params.escalationId,
        params.campaignId,
        params.factKeyHash,
        params.missingFactKeysJson,
        params.nowIso,
      ],
    );
    await tx.execute(
      `INSERT INTO hitl_escalation_waiters (escalation_id, target_call_id, created_at)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [params.escalationId, params.targetCallId, params.nowIso],
    );
    const createdRows = await tx.query<HitlEscalationRow>(
      "SELECT * FROM hitl_escalations WHERE escalation_id = $1",
      [params.escalationId],
    );
    const row = createdRows[0];
    if (!row) {
      throw new Error(`Failed to read back created hitl_escalation ${params.escalationId}`);
    }
    return { escalation: row, created: true };
  }

  public async markRinging(
    tx: DbTransaction,
    escalationId: string,
    userCallSid: string,
    nowIso: string,
  ): Promise<void> {
    await tx.execute(
      `UPDATE hitl_escalations
       SET status = 'RINGING', user_call_sid = $1, ring_started_at = $2, updated_at = $2
       WHERE escalation_id = $3`,
      [userCallSid, nowIso, escalationId],
    );
  }

  public async markSmsSent(tx: DbTransaction, escalationId: string, nowIso: string): Promise<void> {
    await tx.execute(
      `UPDATE hitl_escalations
       SET status = 'SMS_SENT', updated_at = $1
       WHERE escalation_id = $2`,
      [nowIso, escalationId],
    );
  }

  public async narrowMissingKeys(
    tx: DbTransaction,
    escalationId: string,
    remainingKeys: readonly string[],
    nowIso: string,
  ): Promise<void> {
    await tx.execute(
      `UPDATE hitl_escalations
       SET missing_fact_keys_json = $1,
           status = 'AWAITING_ASYNC_REPLY',
           updated_at = $2
       WHERE escalation_id = $3`,
      [JSON.stringify(remainingKeys), nowIso, escalationId],
    );
  }

  public async resolve(
    tx: DbTransaction,
    escalationId: string,
    resolvedFactsJson: string,
    nowIso: string,
  ): Promise<void> {
    await tx.execute(
      `UPDATE hitl_escalations
       SET status = 'RESOLVED', resolved_facts_json = $1, updated_at = $2
       WHERE escalation_id = $3`,
      [resolvedFactsJson, nowIso, escalationId],
    );
  }

  public async listOpenByCampaign(
    tx: DbTransaction,
    campaignId: string,
  ): Promise<readonly HitlEscalationRow[]> {
    return tx.query<HitlEscalationRow>(
      `SELECT * FROM hitl_escalations
       WHERE campaign_id = $1
         AND status IN ('PENDING', 'RINGING', 'SMS_SENT', 'AWAITING_ASYNC_REPLY')
       ORDER BY created_at ASC`,
      [campaignId],
    );
  }

  public async listWaiters(
    tx: DbTransaction,
    escalationId: string,
  ): Promise<readonly HitlWaiterRow[]> {
    return tx.query<HitlWaiterRow>(
      "SELECT * FROM hitl_escalation_waiters WHERE escalation_id = $1 ORDER BY created_at ASC",
      [escalationId],
    );
  }

  public async claimDialLease(
    tx: DbTransaction,
    params: {
      readonly campaignId: string;
      readonly leaseToken: string;
      readonly nowIso: string;
      readonly expiresAt: string;
    },
  ): Promise<boolean> {
    const res = await tx.execute(
      `UPDATE campaigns
       SET hitl_dial_lease_token = $1,
           hitl_dial_expires_at = $2,
           updated_at = $3
       WHERE campaign_id = $4
         AND (hitl_dial_lease_token IS NULL OR hitl_dial_expires_at <= $3)`,
      [params.leaseToken, params.expiresAt, params.nowIso, params.campaignId],
    );
    return res.rowCount === 1;
  }

  public async attachCallSidToDialLease(
    tx: DbTransaction,
    params: {
      readonly campaignId: string;
      readonly leaseToken: string;
      readonly callSid: string;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const res = await tx.execute(
      `UPDATE campaigns
       SET active_hitl_call_sid = $1,
           updated_at = $2
       WHERE campaign_id = $3
         AND hitl_dial_lease_token = $4`,
      [params.callSid, params.nowIso, params.campaignId, params.leaseToken],
    );
    return res.rowCount === 1;
  }

  public async releaseDialLease(
    tx: DbTransaction,
    params: {
      readonly campaignId: string;
      readonly leaseToken: string;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const res = await tx.execute(
      `UPDATE campaigns
       SET active_hitl_call_sid = NULL,
           hitl_dial_lease_token = NULL,
           hitl_dial_expires_at = NULL,
           updated_at = $1
       WHERE campaign_id = $2
         AND hitl_dial_lease_token = $3`,
      [params.nowIso, params.campaignId, params.leaseToken],
    );
    return res.rowCount === 1;
  }
}
