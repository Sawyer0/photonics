import { normalizeEndpointAddress } from "@swarm-voice/contracts";
import type { DbTransaction } from "../../infra/db/client.js";
import type {
  DriverRecord,
  DriverRepo,
} from "../../infra/db/repositories/driver.repo.js";

export interface DriverProfile {
  readonly id: string | null;
  readonly displayName: string;
  readonly carrier: string | null;
  readonly loadId: string | null;
  readonly lane: string | null;
}

export type DriverIdentity =
  | { readonly kind: "KNOWN"; readonly profile: DriverProfile }
  | {
      readonly kind: "UNKNOWN";
      readonly profile: DriverProfile;
      readonly maskedHint: string;
    }
  | { readonly kind: "AMBIGUOUS"; readonly profile: DriverProfile };

/** What the agent assumes when the caller is not a rostered driver. */
export const NEW_DRIVER_PROFILE: DriverProfile = {
  id: null,
  displayName: "New driver",
  carrier: null,
  loadId: null,
  lane: null,
};

/** Only the last four digits ever reach a log line. */
export function maskPhoneNumber(raw: string): string {
  const digits = raw.replace(/\D/gu, "");
  const tail = digits.slice(-4);
  return tail.length === 0 ? "unknown" : `***${tail}`;
}

function toProfile(driver: DriverRecord): DriverProfile {
  return {
    id: driver.id,
    displayName: driver.display_name,
    carrier: driver.carrier,
    loadId: driver.load_id,
    lane: driver.lane,
  };
}

/**
 * Resolves an inbound caller to the driver roster by exact match on the
 * normalized E.164 value. A malformed number, a miss, or more than one match
 * all fall back to the default profile: the caller is never rejected and no
 * identity is chosen by row order.
 */
export async function resolveDriverIdentity(
  tx: DbTransaction,
  driverRepo: DriverRepo,
  rawNumber: string,
): Promise<DriverIdentity> {
  const normalized = normalizeEndpointAddress(rawNumber);
  if (normalized === null || normalized.kind !== "phone") {
    return {
      kind: "UNKNOWN",
      profile: NEW_DRIVER_PROFILE,
      maskedHint: maskPhoneNumber(rawNumber),
    };
  }
  const matches = await driverRepo.findAllByPhone(tx, normalized.address);
  const [driver, ...rest] = matches;
  if (driver === undefined) {
    return {
      kind: "UNKNOWN",
      profile: NEW_DRIVER_PROFILE,
      maskedHint: maskPhoneNumber(rawNumber),
    };
  }
  if (rest.length > 0) {
    return { kind: "AMBIGUOUS", profile: NEW_DRIVER_PROFILE };
  }
  return { kind: "KNOWN", profile: toProfile(driver) };
}
