import type { DbTransaction } from "../client.js";

export interface CallerIdRouteRow extends Record<string, unknown> {
  readonly route_id: string;
  readonly from_number: string;
  readonly to_number: string;
  readonly campaign_id: string;
  readonly target_call_id: string;
  readonly expires_at: string;
  readonly created_at: string;
}

export class RoutingRepo {
  public async upsertRoute(tx: DbTransaction, row: CallerIdRouteRow): Promise<void> {
    await tx.execute(
      `INSERT INTO caller_id_routes (
        route_id, from_number, to_number, campaign_id, target_call_id, expires_at, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (route_id) DO UPDATE SET
        expires_at = excluded.expires_at`,
      [
        row.route_id,
        row.from_number,
        row.to_number,
        row.campaign_id,
        row.target_call_id,
        row.expires_at,
        row.created_at,
      ],
    );
  }

  public async findActiveRoute(
    tx: DbTransaction,
    fromNumber: string,
    toNumber: string,
    nowIso: string,
  ): Promise<CallerIdRouteRow | null> {
    const rows = await tx.query<CallerIdRouteRow>(
      `SELECT * FROM caller_id_routes
       WHERE from_number = $1 AND to_number = $2 AND expires_at > $3
       ORDER BY created_at DESC
       LIMIT 1`,
      [fromNumber, toNumber, nowIso],
    );
    return rows[0] ?? null;
  }
}
