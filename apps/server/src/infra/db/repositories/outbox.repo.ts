import type { DbClient, DbTransaction } from "../client.js";

export type OutboxStatus =
  | "PENDING"
  | "CLAIMED"
  | "DISPATCHED"
  | "FAILED"
  | "UNRESOLVED";

export interface EffectOutboxRow extends Record<string, unknown> {
  readonly effect_id: string;
  readonly campaign_id: string;
  readonly target_call_id: string | null;
  readonly command_id: string | null;
  readonly effect_type: string;
  readonly payload_json: string;
  readonly status: OutboxStatus;
  readonly claim_token: string | null;
  readonly claim_expires_at: string | null;
  readonly attempt_count: number;
  readonly provider_ref: string | null;
  readonly error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly dispatched_at: string | null;
}

export class OutboxRepo {
  public async enqueue(
    tx: DbTransaction,
    params: {
      readonly effectId: string;
      readonly campaignId: string;
      readonly targetCallId: string | null;
      readonly commandId: string | null;
      readonly effectType: string;
      readonly payloadJson: string;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const res = await tx.execute(
      `INSERT INTO effect_outbox (
        effect_id, campaign_id, target_call_id, command_id, effect_type,
        payload_json, status, claim_token, claim_expires_at, attempt_count,
        provider_ref, error_message, created_at, updated_at, dispatched_at
      ) VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', NULL, NULL, 0, NULL, NULL, $7, $7, NULL)
      ON CONFLICT (effect_id) DO NOTHING`,
      [
        params.effectId,
        params.campaignId,
        params.targetCallId,
        params.commandId,
        params.effectType,
        params.payloadJson,
        params.nowIso,
      ],
    );
    return res.rowCount === 1;
  }

  public async claimPending(
    db: DbClient,
    params: {
      readonly claimToken: string;
      readonly nowIso: string;
      readonly claimExpiresAt: string;
      readonly limit?: number;
    },
  ): Promise<readonly EffectOutboxRow[]> {
    const limit = params.limit ?? 20;
    return db.transaction(async (tx) => {
      const lockClause = tx.dialect === "postgres" ? " FOR UPDATE SKIP LOCKED" : "";
      const candidates = await tx.query<EffectOutboxRow>(
        `SELECT * FROM effect_outbox
         WHERE status = 'PENDING'
            OR (status = 'CLAIMED'
                AND (claim_expires_at IS NULL OR claim_expires_at <= $1))
         ORDER BY created_at ASC
         LIMIT $2${lockClause}`,
        [params.nowIso, limit],
      );
      if (candidates.length === 0) {
        return [];
      }

      const placeholders = candidates.map((_, idx) => `$${idx + 4}`).join(", ");
      const ids = candidates.map((row) => row.effect_id);
      await tx.execute(
        `UPDATE effect_outbox
         SET status = 'CLAIMED',
             claim_token = $1,
             claim_expires_at = $2,
             attempt_count = attempt_count + 1,
             updated_at = $3
         WHERE effect_id IN (${placeholders})
           AND (status = 'PENDING'
                OR (status = 'CLAIMED'
                    AND (claim_expires_at IS NULL OR claim_expires_at <= $3)))`,
        [params.claimToken, params.claimExpiresAt, params.nowIso, ...ids],
      );

      return tx.query<EffectOutboxRow>(
        `SELECT * FROM effect_outbox
         WHERE claim_token = $1 AND status = 'CLAIMED'
         ORDER BY created_at ASC`,
        [params.claimToken],
      );
    });
  }

  public async markDispatched(
    tx: DbTransaction,
    params: {
      readonly effectId: string;
      readonly claimToken: string;
      readonly providerRef: string | null;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const res = await tx.execute(
      `UPDATE effect_outbox
       SET status = 'DISPATCHED',
           provider_ref = $1,
           dispatched_at = $2,
           updated_at = $2
       WHERE effect_id = $3 AND claim_token = $4 AND status = 'CLAIMED'`,
      [params.providerRef, params.nowIso, params.effectId, params.claimToken],
    );
    return res.rowCount === 1;
  }

  /** Persists the provider reference of a partially completed effect. */
  public async recordProviderRef(
    tx: DbTransaction,
    params: {
      readonly effectId: string;
      readonly claimToken: string;
      readonly providerRef: string;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const res = await tx.execute(
      `UPDATE effect_outbox
       SET provider_ref = $1, updated_at = $2
       WHERE effect_id = $3 AND claim_token = $4 AND status = 'CLAIMED'`,
      [params.providerRef, params.nowIso, params.effectId, params.claimToken],
    );
    return res.rowCount === 1;
  }

  /** Returns a claimed effect to PENDING so it can be retried. */
  public async releaseClaim(
    tx: DbTransaction,
    params: {
      readonly effectId: string;
      readonly claimToken: string;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const res = await tx.execute(
      `UPDATE effect_outbox
       SET status = 'PENDING', claim_token = NULL, claim_expires_at = NULL, updated_at = $1
       WHERE effect_id = $2 AND claim_token = $3 AND status = 'CLAIMED'`,
      [params.nowIso, params.effectId, params.claimToken],
    );
    return res.rowCount === 1;
  }

  public async markFailedOrUnresolved(
    tx: DbTransaction,
    params: {
      readonly effectId: string;
      readonly claimToken: string;
      readonly status: "FAILED" | "UNRESOLVED";
      readonly errorMessage: string;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const res = await tx.execute(
      `UPDATE effect_outbox
       SET status = $1,
           error_message = $2,
           updated_at = $3
       WHERE effect_id = $4 AND claim_token = $5 AND status = 'CLAIMED'`,
      [params.status, params.errorMessage, params.nowIso, params.effectId, params.claimToken],
    );
    return res.rowCount === 1;
  }

  public async findById(
    tx: DbTransaction | DbClient,
    effectId: string,
  ): Promise<EffectOutboxRow | null> {
    const rows = await tx.query<EffectOutboxRow>(
      `SELECT * FROM effect_outbox WHERE effect_id = $1`,
      [effectId],
    );
    return rows[0] ?? null;
  }

  public async findByCampaign(
    tx: DbTransaction | DbClient,
    campaignId: string,
  ): Promise<readonly EffectOutboxRow[]> {
    return tx.query<EffectOutboxRow>(
      `SELECT * FROM effect_outbox WHERE campaign_id = $1 ORDER BY created_at ASC`,
      [campaignId],
    );
  }

  public async findUnresolved(
    tx: DbTransaction | DbClient,
    limit = 50,
  ): Promise<readonly EffectOutboxRow[]> {
    return tx.query<EffectOutboxRow>(
      `SELECT * FROM effect_outbox
       WHERE status = 'UNRESOLVED'
       ORDER BY updated_at ASC
       LIMIT $1`,
      [limit],
    );
  }

  public async reconcileOutcome(
    tx: DbTransaction,
    params: {
      readonly effectId: string;
      readonly providerRef: string | null;
      readonly status: "DISPATCHED" | "FAILED";
      readonly errorMessage: string | null;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const dispatchedAt = params.status === "DISPATCHED" ? params.nowIso : null;
    const res = await tx.execute(
      `UPDATE effect_outbox
       SET status = $1,
           provider_ref = COALESCE($2, provider_ref),
           error_message = $3,
           dispatched_at = COALESCE($4, dispatched_at),
           updated_at = $5
       WHERE effect_id = $6
         AND status IN ('CLAIMED', 'UNRESOLVED', 'PENDING')`,
      [
        params.status,
        params.providerRef,
        params.errorMessage,
        dispatchedAt,
        params.nowIso,
        params.effectId,
      ],
    );
    return res.rowCount === 1;
  }
}
