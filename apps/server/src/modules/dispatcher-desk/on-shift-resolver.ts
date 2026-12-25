import type { DbTransaction } from "../../infra/db/client.js";
import type { DispatcherRecord, DispatcherRepo } from "../../infra/db/repositories/dispatcher.repo.js";

export type OnShiftResolution =
  | { readonly kind: "DISPATCHER"; readonly dispatcher: DispatcherRecord }
  | { readonly kind: "NONE"; readonly reason: "NO_DISPATCHER_ON_SHIFT" };

export interface OnShiftResolverDeps {
  readonly dispatcherRepo: DispatcherRepo;
}

function laneMatches(dispatcher: DispatcherRecord, lane: string): boolean {
  const wanted = lane.trim().toLowerCase();
  return dispatcher.lane_set.some((entry) => entry.trim().toLowerCase() === wanted);
}

/**
 * Lane match first, then any on-shift dispatcher, then a typed "nobody on
 * shift" answer.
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
  return { kind: "DISPATCHER", dispatcher: chosen };
}
