import type { EndpointKind } from "@swarm-voice/contracts";
import type { DbTransaction } from "../../infra/db/client.js";
import type { DispatcherRecord, DispatcherRepo } from "../../infra/db/repositories/dispatcher.repo.js";
import type { UserEndpointRepo } from "../../infra/db/repositories/user-endpoint.repo.js";

export interface DeskDialEndpoint {
  readonly id: string;
  readonly address: string;
  readonly kind: EndpointKind;
  readonly target: "DESK" | "CELL";
}

export type OnShiftResolution =
  | {
      readonly kind: "DISPATCHER";
      readonly dispatcher: DispatcherRecord;
      readonly endpoint: DeskDialEndpoint;
    }
  | { readonly kind: "NONE"; readonly reason: "NO_DISPATCHER_ON_SHIFT" };

export interface OnShiftResolverDeps {
  readonly dispatcherRepo: DispatcherRepo;
  readonly userEndpointRepo: UserEndpointRepo;
}

function laneMatches(dispatcher: DispatcherRecord, lane: string): boolean {
  const wanted = lane.trim().toLowerCase();
  return dispatcher.lane_set.some((entry) => entry.trim().toLowerCase() === wanted);
}

/**
 * Lane match first, then any on-shift dispatcher, then a typed "nobody on
 * shift" answer. Cell fallback only when the dispatcher has a cell endpoint row
 * and their stored preference selects it; a desk endpoint is the default.
 */
export async function resolveOnShiftDispatcher(
  tx: DbTransaction,
  deps: OnShiftResolverDeps,
  params: {
    readonly lane?: string;
    readonly nowIso: string;
    readonly excludeDispatcherIds?: readonly string[];
  },
): Promise<OnShiftResolution> {
  const excluded = new Set(params.excludeDispatcherIds ?? []);
  const onShift = (await deps.dispatcherRepo.listOnShift(tx, params.nowIso)).filter(
    (dispatcher) => !excluded.has(dispatcher.id),
  );
  const laneMatch =
    params.lane === undefined
      ? undefined
      : onShift.find((dispatcher) => laneMatches(dispatcher, params.lane ?? ""));
  const [first] = onShift;
  const chosen = laneMatch ?? first;
  if (chosen === undefined) {
    return { kind: "NONE", reason: "NO_DISPATCHER_ON_SHIFT" };
  }

  const preferredId = await deps.userEndpointRepo.findPrimaryEndpointId(
    tx,
    chosen.user_key,
  );
  if (chosen.cell_endpoint_id !== null && preferredId === chosen.cell_endpoint_id) {
    const cell = await deps.userEndpointRepo.findById(tx, chosen.cell_endpoint_id);
    if (cell !== null) {
      return {
        kind: "DISPATCHER",
        dispatcher: chosen,
        endpoint: {
          id: cell.id,
          address: cell.address,
          kind: cell.kind,
          target: "CELL",
        },
      };
    }
  }

  const desk = await deps.userEndpointRepo.findById(tx, chosen.desk_endpoint_id);
  if (desk === null) {
    return { kind: "NONE", reason: "NO_DISPATCHER_ON_SHIFT" };
  }
  return {
    kind: "DISPATCHER",
    dispatcher: chosen,
    endpoint: {
      id: desk.id,
      address: desk.address,
      kind: desk.kind,
      target: "DESK",
    },
  };
}
