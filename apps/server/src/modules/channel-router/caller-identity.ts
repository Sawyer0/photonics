import { normalizeEndpointAddress } from "@swarm-voice/contracts";
import type { DbClient } from "../../infra/db/client.js";
import type {
  CallerIdRouteRow,
  RoutingRepo,
} from "../../infra/db/repositories/routing.repo.js";
import type { UserEndpointRepo } from "../../infra/db/repositories/user-endpoint.repo.js";

export interface CallerIdentity {
  readonly addresses: readonly string[];
  readonly userKey: string | null;
  readonly kind: "phone" | "sip" | null;
}

/**
 * Maps an inbound `From` value to the dispatcher behind it.
 *
 * A SIP softphone and a desk phone can belong to the same dispatcher, so a
 * match on one address expands to every address registered for that user. An
 * unmatched caller keeps only its own normalized address and falls through to
 * inbound triage.
 */
export async function resolveCallerIdentity(
  db: DbClient,
  userEndpointRepo: UserEndpointRepo | undefined,
  fromNumber: string,
): Promise<CallerIdentity> {
  const normalized = normalizeEndpointAddress(fromNumber);
  const canonical = normalized?.address ?? fromNumber;
  if (userEndpointRepo === undefined || normalized === null) {
    return { addresses: [canonical], userKey: null, kind: normalized?.kind ?? null };
  }
  const resolved = await db.transaction(
    async (tx): Promise<{ userKey: string | null; addresses: readonly string[] }> => {
      const match = await userEndpointRepo.findByAddress(tx, canonical);
      if (match === null) {
        return { userKey: null, addresses: [canonical] };
      }
      const siblings = await userEndpointRepo.listByUserKey(tx, match.user_key);
      const addresses = new Set<string>([canonical]);
      for (const sibling of siblings) {
        addresses.add(sibling.address);
      }
      return { userKey: match.user_key, addresses: [...addresses] };
    },
  );
  return { ...resolved, kind: normalized.kind };
}

function routeRank(role: CallerIdRouteRow["route_role"]): number {
  return role === "USER_HITL" ? 0 : 1;
}

/**
 * Finds unexpired voice routes for every address a caller may be reachable on,
 * de-duplicated by role/campaign/target and ordered `USER_HITL` first.
 */
export async function findCallerVoiceRoutes(params: {
  readonly db: DbClient;
  readonly routingRepo: RoutingRepo;
  readonly userEndpointRepo: UserEndpointRepo | undefined;
  readonly fromNumber: string;
  readonly toNumber: string;
  readonly nowIso: string;
}): Promise<readonly CallerIdRouteRow[]> {
  const identity = await resolveCallerIdentity(
    params.db,
    params.userEndpointRepo,
    params.fromNumber,
  );
  return params.db.transaction(async (tx) => {
    const byTarget = new Map<string, CallerIdRouteRow>();
    for (const address of identity.addresses) {
      const routes = await params.routingRepo.findActiveRoutes(
        tx,
        params.toNumber,
        address,
        "voice",
        params.nowIso,
      );
      for (const route of routes) {
        const key = `${route.route_role}:${route.campaign_id}:${route.target_call_id}`;
        byTarget.set(key, route);
      }
    }
    return [...byTarget.values()].sort(
      (left, right) =>
        routeRank(left.route_role) - routeRank(right.route_role) ||
        right.created_at.localeCompare(left.created_at),
    );
  });
}
