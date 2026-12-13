import {
  DispatcherShiftStateSchema,
  type DispatcherShiftState,
} from "@swarm-voice/contracts";
import { z } from "zod";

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

export function toDispatcher(row: Record<string, unknown>): DispatcherRecord {
  const parsed = DispatcherRowSchema.parse(row);
  return { ...parsed, lane_set: parseLaneSet(parsed.lane_set) };
}

export function toShift(row: Record<string, unknown>): ShiftRecord {
  const parsed = ShiftRowSchema.parse(row);
  return {
    id: parsed.id,
    dispatcher_id: parsed.dispatcher_id,
    starts_at: parsed.starts_at,
    ends_at: parsed.ends_at,
    state: parsed.state,
  };
}
