import { DriverEndpointSchema } from "@swarm-voice/contracts";
import { z } from "zod";
import type { DbTransaction } from "../client.js";

const DriverRowSchema = z.object({
  id: z.string(),
  phone_e164: DriverEndpointSchema,
  display_name: z.string(),
  carrier: z.string().nullable(),
  load_id: z.string().nullable(),
  lane: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export interface DriverRecord {
  readonly id: string;
  readonly phone_e164: string;
  readonly display_name: string;
  readonly carrier: string | null;
  readonly load_id: string | null;
  readonly lane: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

function toDriver(row: Record<string, unknown>): DriverRecord {
  return DriverRowSchema.parse(row);
}

export interface InsertDriverParams {
  readonly id: string;
  readonly phoneE164: string;
  readonly displayName: string;
  readonly carrier: string | null;
  readonly loadId: string | null;
  readonly lane: string | null;
  readonly nowIso: string;
}

/** The inbound roster: one row per normalized driver phone number. */
export class DriverRepo {
  /** False when the number already belongs to another driver. */
  public async insert(
    tx: DbTransaction,
    params: InsertDriverParams,
  ): Promise<boolean> {
    const result = await tx.execute(
      `INSERT INTO drivers (
         id, phone_e164, display_name, carrier, load_id, lane, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
       ON CONFLICT (phone_e164) DO NOTHING`,
      [
        params.id,
        params.phoneE164,
        params.displayName,
        params.carrier,
        params.loadId,
        params.lane,
        params.nowIso,
      ],
    );
    return result.rowCount === 1;
  }

  /** All matches for a normalized number; more than one is ambiguous. */
  public async findAllByPhone(
    tx: DbTransaction,
    phoneE164: string,
  ): Promise<readonly DriverRecord[]> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT * FROM drivers WHERE phone_e164 = $1 ORDER BY created_at ASC, id ASC`,
      [phoneE164],
    );
    return rows.map(toDriver);
  }

  public async findById(
    tx: DbTransaction,
    driverId: string,
  ): Promise<DriverRecord | null> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT * FROM drivers WHERE id = $1`,
      [driverId],
    );
    const row = rows[0];
    return row === undefined ? null : toDriver(row);
  }

  public async listAll(tx: DbTransaction): Promise<readonly DriverRecord[]> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT * FROM drivers ORDER BY display_name ASC, id ASC`,
    );
    return rows.map(toDriver);
  }

  public async deleteById(
    tx: DbTransaction,
    driverId: string,
  ): Promise<boolean> {
    const result = await tx.execute(`DELETE FROM drivers WHERE id = $1`, [
      driverId,
    ]);
    return result.rowCount === 1;
  }
}
