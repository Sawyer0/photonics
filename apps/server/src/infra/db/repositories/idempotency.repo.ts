import type { DbTransaction } from "../client.js";

export class IdempotencyRepo {
  public async tryClaim(
    tx: DbTransaction,
    idempotencyKey: string,
    source: string,
    createdAtIso: string,
  ): Promise<boolean> {
    const result = await tx.execute(
      `INSERT INTO webhook_idempotency (idempotency_key, source, created_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [idempotencyKey, source, createdAtIso],
    );
    return result.rowCount > 0;
  }
}
