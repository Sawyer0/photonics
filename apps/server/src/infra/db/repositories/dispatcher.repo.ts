import type { DispatcherShiftState } from "@swarm-voice/contracts";
import { z } from "zod";
import type { DbTransaction } from "../client.js";
import {
  toDispatcher,
  toShift,
  type DispatcherRecord,
  type ShiftRecord,
} from "./dispatcher-rows.js";

export type { DispatcherRecord, ShiftRecord } from "./dispatcher-rows.js";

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
