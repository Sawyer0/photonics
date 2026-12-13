import {
  DispatcherShiftStateSchema,
  type DispatcherShiftState,
} from "@swarm-voice/contracts";
import { z } from "zod";
import type { DbTransaction } from "../client.js";

const DispatcherRowSchema = z.object({
  id: z.string(),
  user_key: z.string(),
  display_name: z.string(),
  lane_set: z.string(),
  desk_endpoint_id: z.string(),
  cell_endpoint_id: z.string().nullable(),
  active_call_id: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const LaneSetSchema = z.array(z.string());

export interface DispatcherRecord {
  readonly id: string;
  readonly user_key: string;
  readonly display_name: string;
  readonly lane_set: readonly string[];
  readonly desk_endpoint_id: string;
  readonly cell_endpoint_id: string | null;
  readonly active_call_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const ShiftRowSchema = z.object({
  id: z.string(),
  dispatcher_id: z.string(),
  starts_at: z.string(),
  ends_at: z.string(),
  state: DispatcherShiftStateSchema,
  created_at: z.string(),
  updated_at: z.string(),
});

export interface ShiftRecord {
  readonly id: string;
  readonly dispatcher_id: string;
  readonly starts_at: string;
  readonly ends_at: string;
  readonly state: DispatcherShiftState;
}

/** JSON text in the column; a malformed value throws instead of defaulting. */
function parseLaneSet(raw: string): readonly string[] {
  const value: unknown = JSON.parse(raw);
  return LaneSetSchema.parse(value);
}

function toDispatcher(row: Record<string, unknown>): DispatcherRecord {
  const parsed = DispatcherRowSchema.parse(row);
  return { ...parsed, lane_set: parseLaneSet(parsed.lane_set) };
}

function toShift(row: Record<string, unknown>): ShiftRecord {
  const parsed = ShiftRowSchema.parse(row);
  return {
    id: parsed.id,
    dispatcher_id: parsed.dispatcher_id,
    starts_at: parsed.starts_at,
    ends_at: parsed.ends_at,
    state: parsed.state,
  };
}

export interface UpsertDispatcherParams {
  readonly id: string;
  readonly userKey: string;
  readonly displayName: string;
  readonly laneSet: readonly string[];
  readonly deskEndpointId: string;
  readonly cellEndpointId: string | null;
  readonly nowIso: string;
}

export class DispatcherRepo {
  public async upsert(
    tx: DbTransaction,
    params: UpsertDispatcherParams,
  ): Promise<void> {
    await tx.execute(
      `INSERT INTO dispatchers (
         id, user_key, display_name, lane_set, desk_endpoint_id,
         cell_endpoint_id, active_call_id, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, $7)
       ON CONFLICT (id) DO UPDATE SET
         user_key = excluded.user_key,
         display_name = excluded.display_name,
         lane_set = excluded.lane_set,
         desk_endpoint_id = excluded.desk_endpoint_id,
         cell_endpoint_id = excluded.cell_endpoint_id,
         updated_at = excluded.updated_at`,
      [
        params.id,
        params.userKey,
        params.displayName,
        JSON.stringify(params.laneSet),
        params.deskEndpointId,
        params.cellEndpointId,
        params.nowIso,
      ],
    );
  }

  public async findById(
    tx: DbTransaction,
    dispatcherId: string,
  ): Promise<DispatcherRecord | null> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT * FROM dispatchers WHERE id = $1`,
      [dispatcherId],
    );
    const row = rows[0];
    return row === undefined ? null : toDispatcher(row);
  }

  public async listAll(tx: DbTransaction): Promise<readonly DispatcherRecord[]> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT * FROM dispatchers ORDER BY created_at ASC, id ASC`,
    );
    return rows.map(toDispatcher);
  }

  /**
   * Dispatchers whose current shift window is ON_SHIFT. A BREAK or OFF_SHIFT
   * window is excluded, so "nobody on shift" is a real answer.
   */
  public async listOnShift(
    tx: DbTransaction,
    nowIso: string,
  ): Promise<readonly DispatcherRecord[]> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT d.* FROM dispatchers d
       JOIN dispatcher_shifts s ON s.dispatcher_id = d.id
       WHERE s.state = 'ON_SHIFT' AND s.starts_at <= $1 AND s.ends_at > $1
       ORDER BY d.created_at ASC, d.id ASC`,
      [nowIso],
    );
    return rows.map(toDispatcher);
  }

  public async findCurrentShift(
    tx: DbTransaction,
    dispatcherId: string,
    nowIso: string,
  ): Promise<ShiftRecord | null> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT * FROM dispatcher_shifts
       WHERE dispatcher_id = $1 AND starts_at <= $2 AND ends_at > $2
       ORDER BY starts_at DESC, id DESC
       LIMIT 1`,
      [dispatcherId, nowIso],
    );
    const row = rows[0];
    return row === undefined ? null : toShift(row);
  }

  /**
   * Sets the state of the current window, creating one when the dispatcher has
   * no window covering now. Returns the dispatcher's current shift state.
   */
  public async setShiftState(
    tx: DbTransaction,
    params: {
      readonly dispatcherId: string;
      readonly state: DispatcherShiftState;
      readonly nowIso: string;
      readonly windowEndIso: string;
      readonly newShiftId: string;
    },
  ): Promise<DispatcherShiftState> {
    const updated = await tx.execute(
      `UPDATE dispatcher_shifts
       SET state = $1, updated_at = $2
       WHERE id = (
         SELECT id FROM dispatcher_shifts
         WHERE dispatcher_id = $3 AND starts_at <= $2 AND ends_at > $2
         ORDER BY starts_at DESC, id DESC
         LIMIT 1
       )`,
      [params.state, params.nowIso, params.dispatcherId],
    );
    if (updated.rowCount === 0) {
      await tx.execute(
        `INSERT INTO dispatcher_shifts (
           id, dispatcher_id, starts_at, ends_at, state, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $3, $3)`,
        [
          params.newShiftId,
          params.dispatcherId,
          params.nowIso,
          params.windowEndIso,
          params.state,
        ],
      );
    }
    return params.state;
  }

  /** A second take loses: only an idle dispatcher can own a call. */
  public async claimActiveCall(
    tx: DbTransaction,
    params: {
      readonly dispatcherId: string;
      readonly callId: string;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const result = await tx.execute(
      `UPDATE dispatchers
       SET active_call_id = $1, updated_at = $2
       WHERE id = $3 AND active_call_id IS NULL`,
      [params.callId, params.nowIso, params.dispatcherId],
    );
    return result.rowCount === 1;
  }

  public async releaseActiveCall(
    tx: DbTransaction,
    params: {
      readonly dispatcherId: string;
      readonly callId: string;
      readonly nowIso: string;
    },
  ): Promise<boolean> {
    const result = await tx.execute(
      `UPDATE dispatchers
       SET active_call_id = NULL, updated_at = $1
       WHERE id = $2 AND active_call_id = $3`,
      [params.nowIso, params.dispatcherId, params.callId],
    );
    return result.rowCount === 1;
  }

  public async listWithActiveCall(
    tx: DbTransaction,
  ): Promise<readonly { dispatcher_id: string; call_id: string }[]> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT id, active_call_id FROM dispatchers
       WHERE active_call_id IS NOT NULL
       ORDER BY updated_at ASC, id ASC`,
    );
    return rows.flatMap((row) => {
      const parsed = z
        .object({ id: z.string(), active_call_id: z.string() })
        .parse(row);
      return [{ dispatcher_id: parsed.id, call_id: parsed.active_call_id }];
    });
  }
}
