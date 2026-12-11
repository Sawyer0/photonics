import type { EndpointKind } from "@swarm-voice/contracts";
import type { DbTransaction } from "../client.js";

export interface UserEndpointRow extends Record<string, unknown> {
  readonly id: string;
  readonly user_key: string;
  readonly kind: EndpointKind;
  readonly address: string;
  readonly created_at: string;
}

export interface UpsertUserEndpointParams {
  readonly id: string;
  readonly userKey: string;
  readonly kind: EndpointKind;
  readonly address: string;
  readonly createdAt: string;
}

/** Reads and writes the dispatcher endpoints behind a caller identity. */
export class UserEndpointRepo {
  public async upsert(
    tx: DbTransaction,
    row: UpsertUserEndpointParams,
  ): Promise<void> {
    await tx.execute(
      `INSERT INTO user_endpoints (id, user_key, kind, address, created_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (address) DO UPDATE SET
         user_key = excluded.user_key,
         kind = excluded.kind`,
      [row.id, row.userKey, row.kind, row.address, row.createdAt],
    );
  }

  public async findByAddress(
    tx: DbTransaction,
    address: string,
  ): Promise<UserEndpointRow | null> {
    const rows = await tx.query<UserEndpointRow>(
      `SELECT id, user_key, kind, address, created_at
       FROM user_endpoints
       WHERE address = $1`,
      [address],
    );
    return rows[0] ?? null;
  }

  public async listByUserKey(
    tx: DbTransaction,
    userKey: string,
  ): Promise<readonly UserEndpointRow[]> {
    return tx.query<UserEndpointRow>(
      `SELECT id, user_key, kind, address, created_at
       FROM user_endpoints
       WHERE user_key = $1
       ORDER BY created_at ASC, address ASC`,
      [userKey],
    );
  }
}
