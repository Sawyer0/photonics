import type {
  ActiveDeskCall,
  Dispatcher,
  DispatcherShiftState,
  Driver,
  EscalationQueueItem,
} from "@swarm-voice/contracts";
import type { DispatcherRecord } from "../../infra/db/repositories/dispatcher.repo.js";
import type { DriverRecord } from "../../infra/db/repositories/driver.repo.js";
import type { QueueRecord } from "../../infra/db/repositories/escalation-queue.repo.js";

export function presentDispatcher(
  record: DispatcherRecord,
  shiftState: DispatcherShiftState | null,
): Dispatcher {
  return {
    id: record.id,
    user_key: record.user_key,
    display_name: record.display_name,
    lane_set: [...record.lane_set],
    desk_endpoint_id: record.desk_endpoint_id,
    cell_endpoint_id: record.cell_endpoint_id,
    active_call_id: record.active_call_id,
    shift_state: shiftState,
  };
}

export function presentActiveCalls(
  rows: readonly { readonly dispatcher_id: string; readonly call_id: string }[],
): readonly ActiveDeskCall[] {
  return rows.map((row) => ({
    dispatcher_id: row.dispatcher_id,
    call_id: row.call_id,
  }));
}

export function presentQueueItem(
  row: QueueRecord,
  extras: {
    readonly position: number | null;
    readonly waitSeconds: number;
    readonly driverName: string | null;
  },
): EscalationQueueItem {
  return {
    id: row.id,
    call_id: row.call_id,
    load_id: row.load_id,
    driver_id: row.driver_id,
    driver_name: extras.driverName,
    reason: row.reason,
    summary: row.summary,
    severity: row.severity,
    state: row.state,
    arrived_at: row.arrived_at,
    claimed_by: row.claimed_by,
    claimed_at: row.claimed_at,
    timeout_count: row.timeout_count,
    wait_seconds: extras.waitSeconds,
    position: extras.position,
  };
}

export function presentDriver(record: DriverRecord): Driver {
  return {
    id: record.id,
    phone_e164: record.phone_e164,
    display_name: record.display_name,
    carrier: record.carrier,
    load_id: record.load_id,
    lane: record.lane,
  };
}
