import type { DbTransaction, SqlParam } from "../client.js";

export interface CampaignRow extends Record<string, unknown> {
  readonly campaign_id: string;
  readonly status: string;
  readonly blackboard_version: number;
  readonly spec_json: string;
  readonly blackboard_json: string;
  readonly verified_user_facts_json: string;
  readonly lock_holder_call_id: string | null;
  readonly lock_lease_token: string | null;
  readonly lock_expires_at: string | null;
  readonly winner_call_id: string | null;
  readonly confirmation_ref: string | null;
  readonly near_misses_json?: string;
  readonly pin_hash?: string | null;
  readonly pin_failed_attempts?: number;
  readonly pin_locked_at?: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface AcquireLockParams {
  readonly campaignId: string;
  readonly callId: string;
  readonly leaseToken: string;
  readonly lockExpiresAtIso: string;
  readonly nowIso: string;
  readonly expectedBlackboardVersion: number;
}

export interface ConfirmCommitParams {
  readonly campaignId: string;
  readonly holderCallId: string;
  readonly winnerCallId: string;
  readonly confirmationRef: string;
  readonly leaseToken: string;
  readonly nowIso: string;
}

export class CampaignRepo {
  public async create(tx: DbTransaction, row: CampaignRow): Promise<void> {
    await tx.execute(
      `INSERT INTO campaigns (
        campaign_id, status, blackboard_version, spec_json, blackboard_json,
        verified_user_facts_json,
        lock_holder_call_id, lock_lease_token, lock_expires_at,
        winner_call_id, confirmation_ref, created_at, updated_at, pin_hash
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        row.campaign_id,
        row.status,
        row.blackboard_version,
        row.spec_json,
        row.blackboard_json,
        row.verified_user_facts_json,
        row.lock_holder_call_id,
        row.lock_lease_token,
        row.lock_expires_at,
        row.winner_call_id,
        row.confirmation_ref,
        row.created_at,
        row.updated_at,
        row.pin_hash ?? null,
      ],
    );
  }

  public async findById(tx: DbTransaction, campaignId: string): Promise<CampaignRow | null> {
    const rows = await tx.query<CampaignRow>(
      "SELECT * FROM campaigns WHERE campaign_id = $1",
      [campaignId],
    );
    return rows[0] ?? null;
  }

  public async updateBlackboardAndStatus(
    tx: DbTransaction,
    params: {
      readonly campaignId: string;
      readonly status: string;
      readonly blackboardVersion: number;
      readonly blackboardJson: string;
      readonly verifiedUserFacts: Readonly<Record<string, unknown>>;
      readonly updatedAtIso: string;
      readonly nearMisses?: readonly unknown[];
    },
  ): Promise<void> {
    const assignments = [
      "status = $1",
      "blackboard_version = $2",
      "blackboard_json = $3",
      "verified_user_facts_json = $4",
      "updated_at = $5",
    ];
    const values: SqlParam[] = [
      params.status,
      params.blackboardVersion,
      params.blackboardJson,
      JSON.stringify(params.verifiedUserFacts),
      params.updatedAtIso,
    ];
    if (params.nearMisses !== undefined) {
      assignments.push(`near_misses_json = $${values.length + 1}`);
      values.push(JSON.stringify(params.nearMisses));
    }
    values.push(params.campaignId);
    await tx.execute(
      `UPDATE campaigns SET ${assignments.join(", ")}
       WHERE campaign_id = $${values.length}`,
      values,
    );
  }

  public async acquireCommitLock(
    tx: DbTransaction,
    params: AcquireLockParams,
  ): Promise<CampaignRow | null> {
    const rows = await tx.query<CampaignRow>(
      `UPDATE campaigns
       SET status = 'LOCKED',
           lock_holder_call_id = $1,
           lock_lease_token = $2,
           lock_expires_at = $3,
           lock_acquired_at = $4,
           blackboard_version = blackboard_version + 1,
           updated_at = $4
       WHERE campaign_id = $5
         AND blackboard_version = $6
         AND (status = 'ACTIVE' OR (status = 'LOCKED' AND lock_expires_at <= $4))
       RETURNING *`,
      [
        params.callId,
        params.leaseToken,
        params.lockExpiresAtIso,
        params.nowIso,
        params.campaignId,
        params.expectedBlackboardVersion,
      ],
    );
    return rows[0] ?? null;
  }

  public async confirmCommit(
    tx: DbTransaction,
    params: ConfirmCommitParams,
  ): Promise<CampaignRow | null> {
    const rows = await tx.query<CampaignRow>(
      `UPDATE campaigns
       SET status = 'BOOKED',
           winner_call_id = $1,
           confirmation_ref = $2,
           lock_holder_call_id = NULL,
           lock_lease_token = NULL,
           lock_expires_at = NULL,
           lock_acquired_at = NULL,
           blackboard_version = blackboard_version + 1,
           updated_at = $3
       WHERE campaign_id = $4
         AND status = 'LOCKED'
         AND lock_holder_call_id = $6
         AND lock_lease_token = $5
         AND lock_expires_at > $3
       RETURNING *`,
      [
        params.winnerCallId,
        params.confirmationRef,
        params.nowIso,
        params.campaignId,
        params.leaseToken,
        params.holderCallId,
      ],
    );
    return rows[0] ?? null;
  }

  public async renewCommitLock(
    tx: DbTransaction,
    params: {
      readonly campaignId: string;
      readonly holderCallId: string;
      readonly leaseToken: string;
      readonly lockExpiresAtIso: string;
      readonly nowIso: string;
    },
  ): Promise<CampaignRow | null> {
    const rows = await tx.query<CampaignRow>(
      `UPDATE campaigns
       SET lock_expires_at = $1,
           blackboard_version = blackboard_version + 1,
           updated_at = $2
       WHERE campaign_id = $3
         AND status = 'LOCKED'
         AND lock_holder_call_id = $4
         AND lock_lease_token = $5
         AND lock_expires_at > $2
       RETURNING *`,
      [
        params.lockExpiresAtIso,
        params.nowIso,
        params.campaignId,
        params.holderCallId,
        params.leaseToken,
      ],
    );
    return rows[0] ?? null;
  }

  public async releaseCommitLock(
    tx: DbTransaction,
    params: {
      readonly campaignId: string;
      readonly holderCallId: string;
      readonly leaseToken: string;
      readonly nowIso: string;
    },
  ): Promise<CampaignRow | null> {
    const rows = await tx.query<CampaignRow>(
      `UPDATE campaigns
       SET status = 'ACTIVE',
           lock_holder_call_id = NULL,
           lock_lease_token = NULL,
           lock_expires_at = NULL,
           lock_acquired_at = NULL,
           blackboard_version = blackboard_version + 1,
           updated_at = $1
       WHERE campaign_id = $2
         AND status = 'LOCKED'
         AND lock_holder_call_id = $3
         AND lock_lease_token = $4
       RETURNING *`,
      [
        params.nowIso,
        params.campaignId,
        params.holderCallId,
        params.leaseToken,
      ],
    );
    return rows[0] ?? null;
  }

  public async findPinState(
    tx: DbTransaction,
    campaignId: string,
  ): Promise<PinState | null> {
    const rows = await tx.query<{
      pin_hash: string | null;
      pin_failed_attempts: number | null;
      pin_locked_at: string | null;
    }>(
      `SELECT pin_hash, pin_failed_attempts, pin_locked_at
       FROM campaigns WHERE campaign_id = $1`,
      [campaignId],
    );
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    return {
      pinHash: row.pin_hash ?? null,
      failedAttempts: row.pin_failed_attempts ?? 0,
      lockedAt: row.pin_locked_at ?? null,
    };
  }

  public async resetPinAttempts(
    tx: DbTransaction,
    campaignId: string,
    pinHash: string,
  ): Promise<void> {
    await tx.execute(
      `UPDATE campaigns
       SET pin_failed_attempts = 0, pin_locked_at = NULL
       WHERE campaign_id = $1 AND pin_hash = $2`,
      [campaignId, pinHash],
    );
  }

  public async recordPinFailure(
    tx: DbTransaction,
    params: {
      readonly campaignId: string;
      readonly expectedAttempts: number;
      readonly lockAfterAttempts: number;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const nextAttempts = params.expectedAttempts + 1;
    const lockedAt =
      nextAttempts >= params.lockAfterAttempts ? params.nowIso : null;
    const result = await tx.execute(
      `UPDATE campaigns
       SET pin_failed_attempts = $1, pin_locked_at = $2
       WHERE campaign_id = $3 AND pin_failed_attempts = $4`,
      [nextAttempts, lockedAt, params.campaignId, params.expectedAttempts],
    );
    return result.rowCount > 0;
  }
}

export interface PinState {
  readonly pinHash: string | null;
  readonly failedAttempts: number;
  readonly lockedAt: string | null;
}
