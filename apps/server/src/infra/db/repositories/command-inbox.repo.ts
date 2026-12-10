import type { DbClient, DbTransaction } from "../client.js";

export type CommandStatus = "PENDING" | "CLAIMED" | "COMPLETED" | "FAILED";

export interface CampaignCommandRow extends Record<string, unknown> {
  readonly command_id: string;
  readonly campaign_id: string;
  readonly command_type: string;
  readonly idempotency_key: string;
  readonly request_hash: string;
  readonly input_json: string;
  readonly campaign_seq: number;
  readonly status: CommandStatus;
  readonly worker_token: string | null;
  readonly lease_expires_at: string | null;
  readonly attempt_count: number;
  readonly result_json: string | null;
  readonly error_code: string | null;
  readonly error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly completed_at: string | null;
}

export interface CampaignLeaseRow extends Record<string, unknown> {
  readonly campaign_id: string;
  readonly owner_token: string;
  readonly fencing_token: number;
  readonly lease_expires_at: string;
  readonly updated_at: string;
}

export type AcceptCommandResult =
  | { readonly status: "ACCEPTED"; readonly command: CampaignCommandRow }
  | { readonly status: "DUPLICATE"; readonly command: CampaignCommandRow }
  | { readonly status: "CONFLICT"; readonly command: CampaignCommandRow };

export interface ClaimedCommand {
  readonly command: CampaignCommandRow;
  readonly fencingToken: number;
}

export class CommandInboxRepo {
  public async acceptCommand(
    db: DbClient,
    params: {
      readonly commandId: string;
      readonly campaignId: string;
      readonly commandType: string;
      readonly idempotencyKey: string;
      readonly requestHash: string;
      readonly inputJson: string;
      readonly nowIso: string;
    },
  ): Promise<AcceptCommandResult> {
    return db.transaction((tx) => this.acceptCommandTx(tx, params));
  }

  /**
   * Accepts a command inside a caller-owned transaction so the command row and
   * its outbox effects commit atomically.
   */
  public async acceptCommandTx(
    tx: DbTransaction,
    params: {
      readonly commandId: string;
      readonly campaignId: string;
      readonly commandType: string;
      readonly idempotencyKey: string;
      readonly requestHash: string;
      readonly inputJson: string;
      readonly nowIso: string;
    },
  ): Promise<AcceptCommandResult> {
    // Serializes campaign_seq allocation per campaign on Postgres. SQLite
    // already runs transactions one at a time.
    await this.lockCampaign(tx, params.campaignId);

    const existing = await this.getByIdempotencyKey(tx, params.idempotencyKey);
    if (existing) {
      if (existing.request_hash !== params.requestHash) {
        return { status: "CONFLICT", command: existing };
      }
      return { status: "DUPLICATE", command: existing };
    }

    const seqRows = await tx.query<{ next_seq: number }>(
      `SELECT COALESCE(MAX(campaign_seq), 0) + 1 AS next_seq
       FROM campaign_commands
       WHERE campaign_id = $1`,
      [params.campaignId],
    );
    const nextSeq = Number(seqRows[0]?.next_seq ?? 1);

    await tx.execute(
      `INSERT INTO campaign_commands (
        command_id, campaign_id, command_type, idempotency_key, request_hash,
        input_json, campaign_seq, status, worker_token, lease_expires_at,
        attempt_count, result_json, error_code, error_message,
        created_at, updated_at, completed_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, 'PENDING', NULL, NULL, 0,
        NULL, NULL, NULL, $8, $8, NULL
      )`,
      [
        params.commandId,
        params.campaignId,
        params.commandType,
        params.idempotencyKey,
        params.requestHash,
        params.inputJson,
        nextSeq,
        params.nowIso,
      ],
    );

    const inserted = await tx.query<CampaignCommandRow>(
      "SELECT * FROM campaign_commands WHERE command_id = $1",
      [params.commandId],
    );
    const row = inserted[0];
    if (!row) {
      throw new Error(`Failed to read back accepted command ${params.commandId}`);
    }
    return { status: "ACCEPTED", command: row };
  }

  public async getByIdempotencyKey(
    tx: DbTransaction,
    idempotencyKey: string,
  ): Promise<CampaignCommandRow | null> {
    const rows = await tx.query<CampaignCommandRow>(
      "SELECT * FROM campaign_commands WHERE idempotency_key = $1",
      [idempotencyKey],
    );
    return rows[0] ?? null;
  }

  public async claimNextForCampaign(
    db: DbClient,
    params: {
      readonly campaignId: string;
      readonly workerToken: string;
      readonly nowIso: string;
      readonly leaseExpiresAt: string;
    },
  ): Promise<ClaimedCommand | null> {
    return db.transaction(async (tx) => {
      await this.lockCampaign(tx, params.campaignId);
      const lockClause = tx.dialect === "postgres" ? " FOR UPDATE" : "";
      const leaseRows = await tx.query<CampaignLeaseRow>(
        `SELECT * FROM campaign_leases WHERE campaign_id = $1${lockClause}`,
        [params.campaignId],
      );
      const existingLease = leaseRows[0];
      let fencingToken: number;

      if (!existingLease) {
        fencingToken = 1;
        await tx.execute(
          `INSERT INTO campaign_leases (
            campaign_id, owner_token, fencing_token, lease_expires_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5)`,
          [
            params.campaignId,
            params.workerToken,
            fencingToken,
            params.leaseExpiresAt,
            params.nowIso,
          ],
        );
      } else if (
        existingLease.lease_expires_at <= params.nowIso ||
        existingLease.owner_token === params.workerToken
      ) {
        fencingToken = Number(existingLease.fencing_token) + 1;
        await tx.execute(
          `UPDATE campaign_leases
           SET owner_token = $1, fencing_token = $2, lease_expires_at = $3, updated_at = $4
           WHERE campaign_id = $5`,
          [
            params.workerToken,
            fencingToken,
            params.leaseExpiresAt,
            params.nowIso,
            params.campaignId,
          ],
        );
      } else {
        return null;
      }

      const cmdRows = await tx.query<CampaignCommandRow>(
        `SELECT * FROM campaign_commands
         WHERE campaign_id = $1 AND status IN ('PENDING', 'CLAIMED')
         ORDER BY campaign_seq ASC
         LIMIT 1`,
        [params.campaignId],
      );
      const nextCmd = cmdRows[0];
      if (!nextCmd) {
        return null;
      }
      if (
        nextCmd.status === "CLAIMED" &&
        nextCmd.lease_expires_at !== null &&
        nextCmd.lease_expires_at > params.nowIso &&
        nextCmd.worker_token !== params.workerToken
      ) {
        return null;
      }

      const updateRes = await tx.execute(
        `UPDATE campaign_commands
         SET status = 'CLAIMED', worker_token = $1, lease_expires_at = $2,
             attempt_count = attempt_count + 1, updated_at = $3
         WHERE command_id = $4 AND status IN ('PENDING', 'CLAIMED')`,
        [params.workerToken, params.leaseExpiresAt, params.nowIso, nextCmd.command_id],
      );
      if (updateRes.rowCount !== 1) {
        return null;
      }

      const claimedRows = await tx.query<CampaignCommandRow>(
        "SELECT * FROM campaign_commands WHERE command_id = $1",
        [nextCmd.command_id],
      );
      const claimed = claimedRows[0];
      if (!claimed) {
        return null;
      }
      return { command: claimed, fencingToken };
    });
  }

  public async verifyFenceAndComplete(
    tx: DbTransaction,
    params: {
      readonly commandId: string;
      readonly campaignId: string;
      readonly workerToken: string;
      readonly fencingToken: number;
      readonly resultJson: string;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const validLease = await this.hasValidLease(tx, params);
    if (!validLease) {
      return false;
    }
    const res = await tx.execute(
      `UPDATE campaign_commands
       SET status = 'COMPLETED', result_json = $1, updated_at = $2, completed_at = $2
       WHERE command_id = $3 AND worker_token = $4 AND status = 'CLAIMED'`,
      [params.resultJson, params.nowIso, params.commandId, params.workerToken],
    );
    return res.rowCount === 1;
  }

  public async verifyFenceAndFail(
    tx: DbTransaction,
    params: {
      readonly commandId: string;
      readonly campaignId: string;
      readonly workerToken: string;
      readonly fencingToken: number;
      readonly errorCode: string;
      readonly errorMessage: string;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const validLease = await this.hasValidLease(tx, params);
    if (!validLease) {
      return false;
    }
    const res = await tx.execute(
      `UPDATE campaign_commands
       SET status = 'FAILED', error_code = $1, error_message = $2,
           updated_at = $3, completed_at = $3
       WHERE command_id = $4 AND worker_token = $5 AND status = 'CLAIMED'`,
      [
        params.errorCode,
        params.errorMessage,
        params.nowIso,
        params.commandId,
        params.workerToken,
      ],
    );
    return res.rowCount === 1;
  }

  public async releaseClaim(
    tx: DbTransaction,
    params: {
      readonly commandId: string;
      readonly workerToken: string;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const res = await tx.execute(
      `UPDATE campaign_commands
       SET status = 'PENDING', worker_token = NULL, lease_expires_at = NULL, updated_at = $1
       WHERE command_id = $2 AND worker_token = $3 AND status = 'CLAIMED'`,
      [params.nowIso, params.commandId, params.workerToken],
    );
    return res.rowCount === 1;
  }

  public async getCommandById(
    tx: DbTransaction | DbClient,
    commandId: string,
  ): Promise<CampaignCommandRow | null> {
    const rows = await tx.query<CampaignCommandRow>(
      "SELECT * FROM campaign_commands WHERE command_id = $1",
      [commandId],
    );
    return rows[0] ?? null;
  }

  public async listCampaignsWithPendingCommands(
    db: DbClient,
    nowIso: string,
  ): Promise<readonly string[]> {
    const rows = await db.query<{ campaign_id: string }>(
      `SELECT DISTINCT campaign_id
       FROM campaign_commands
       WHERE status = 'PENDING'
          OR (status = 'CLAIMED' AND (lease_expires_at IS NULL OR lease_expires_at <= $1))
       ORDER BY campaign_id ASC`,
      [nowIso],
    );
    return rows.map((row) => row.campaign_id);
  }

  public async renewLease(
    db: DbClient,
    params: {
      readonly campaignId: string;
      readonly commandId: string;
      readonly workerToken: string;
      readonly fencingToken: number;
      readonly nowIso: string;
      readonly leaseExpiresAt: string;
    },
  ): Promise<boolean> {
    return db.transaction(async (tx) => {
      const leaseRes = await tx.execute(
        `UPDATE campaign_leases
         SET lease_expires_at = $1, updated_at = $2
         WHERE campaign_id = $3
           AND owner_token = $4
           AND fencing_token = $5
           AND lease_expires_at > $2`,
        [
          params.leaseExpiresAt,
          params.nowIso,
          params.campaignId,
          params.workerToken,
          params.fencingToken,
        ],
      );
      if (leaseRes.rowCount !== 1) {
        return false;
      }

      const cmdRes = await tx.execute(
        `UPDATE campaign_commands
         SET lease_expires_at = $1, updated_at = $2
         WHERE command_id = $3
           AND worker_token = $4
           AND status = 'CLAIMED'`,
        [params.leaseExpiresAt, params.nowIso, params.commandId, params.workerToken],
      );
      return cmdRes.rowCount === 1;
    });
  }

  private async lockCampaign(
    tx: DbTransaction,
    campaignId: string,
  ): Promise<void> {
    if (tx.dialect !== "postgres") {
      return;
    }
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [campaignId]);
  }

  private async hasValidLease(
    tx: DbTransaction,
    params: {
      readonly campaignId: string;
      readonly workerToken: string;
      readonly fencingToken: number;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const lockClause = tx.dialect === "postgres" ? " FOR UPDATE" : "";
    const rows = await tx.query<CampaignLeaseRow>(
      `SELECT * FROM campaign_leases
       WHERE campaign_id = $1
         AND owner_token = $2
         AND fencing_token = $3
         AND lease_expires_at > $4${lockClause}`,
      [params.campaignId, params.workerToken, params.fencingToken, params.nowIso],
    );
    return rows.length === 1;
  }
}
