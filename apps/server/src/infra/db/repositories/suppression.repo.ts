import type { DbTransaction } from "../client.js";

export interface SuppressionRow extends Record<string, unknown> {
  readonly phone_number: string;
  readonly reason: string;
  readonly created_at: string;
}

export class SuppressionRepo {
  public async addSuppression(
    tx: DbTransaction,
    phoneNumber: string,
    reason: string,
    createdAtIso: string,
    campaignId?: string,
  ): Promise<void> {
    await tx.execute(
      `INSERT INTO suppressions (phone_number, reason, created_at, campaign_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (phone_number) DO UPDATE SET
         reason = excluded.reason,
         campaign_id = COALESCE(excluded.campaign_id, suppressions.campaign_id)`,
      [phoneNumber, reason, createdAtIso, campaignId ?? null],
    );
  }

  public async isSuppressed(tx: DbTransaction, phoneNumber: string): Promise<boolean> {
    const rows = await tx.query<SuppressionRow>(
      "SELECT phone_number FROM suppressions WHERE phone_number = $1",
      [phoneNumber],
    );
    return rows.length > 0;
  }
}
