import type { EndpointKind } from "@swarm-voice/contracts";
import { toUtcIso, type Clock } from "../clock.js";
import type { DbClient, DbTransaction } from "./client.js";
import { DeskMessageRepo } from "./repositories/desk-message.repo.js";
import { DispatcherRepo } from "./repositories/dispatcher.repo.js";
import { DriverRepo } from "./repositories/driver.repo.js";
import { EscalationQueueRepo } from "./repositories/escalation-queue.repo.js";
import { UserEndpointRepo } from "./repositories/user-endpoint.repo.js";

export interface SeedDeskResult {
  readonly dispatchers: number;
  readonly drivers: number;
  readonly closedHistory: number;
}

interface SeedDispatcher {
  readonly id: string;
  readonly userKey: string;
  readonly displayName: string;
  readonly lanes: readonly string[];
  readonly desk: { readonly id: string; readonly address: string };
  readonly cell: { readonly id: string; readonly address: string } | null;
}

const SEED_DISPATCHERS: readonly SeedDispatcher[] = [
  {
    id: "dsp_dana",
    userKey: "dispatcher_dana",
    displayName: "Dana Reed",
    lanes: ["Northeast", "Southeast"],
    desk: { id: "ue_dana_desk", address: "sip:dana@desk.example.com" },
    cell: { id: "ue_dana_cell", address: "+15550001001" },
  },
  {
    id: "dsp_miguel",
    userKey: "dispatcher_miguel",
    displayName: "Miguel Santos",
    lanes: ["West"],
    desk: { id: "ue_miguel_desk", address: "sip:miguel@desk.example.com" },
    cell: null,
  },
];

const SEED_DRIVERS: readonly {
  readonly id: string;
  readonly phone: string;
  readonly name: string;
  readonly carrier: string;
  readonly loadId: string;
  readonly lane: string;
}[] = [
  { id: "drv_marcus", phone: "+15550002001", name: "Marcus Hill", carrier: "Hill Freight", loadId: "LD-4412", lane: "Northeast" },
  { id: "drv_priya", phone: "+15550002002", name: "Priya Nair", carrier: "Nair Logistics", loadId: "LD-7781", lane: "Southeast" },
  { id: "drv_tom", phone: "+15550002003", name: "Tom Becker", carrier: "Becker Haulage", loadId: "LD-1203", lane: "West" },
];

const SEED_HISTORY: readonly { readonly id: string; readonly handledSeconds: number }[] = [
  { id: "q_hist_1", handledSeconds: 150 },
  { id: "q_hist_2", handledSeconds: 180 },
  { id: "q_hist_3", handledSeconds: 210 },
];

async function ensureEndpoint(
  tx: DbTransaction,
  repo: UserEndpointRepo,
  params: {
    readonly id: string;
    readonly userKey: string;
    readonly kind: EndpointKind;
    readonly address: string;
    readonly nowIso: string;
  },
): Promise<string> {
  const existing = await repo.findByAddress(tx, params.address);
  if (existing !== null) {
    return existing.id;
  }
  await repo.upsert(tx, {
    id: params.id,
    userKey: params.userKey,
    kind: params.kind,
    address: params.address,
    createdAt: params.nowIso,
  });
  return params.id;
}

/**
 * Idempotent demo roster: endpoints first, then dispatchers that reference
 * them, then drivers, then closed history that feeds the wait estimate.
 */
export async function seedDesk(
  db: DbClient,
  clock: Clock,
): Promise<SeedDeskResult> {
  const nowIso = toUtcIso(clock.nowMs());
  const dispatcherRepo = new DispatcherRepo();
  const driverRepo = new DriverRepo();
  const queueRepo = new EscalationQueueRepo();
  const endpointRepo = new UserEndpointRepo();
  const messageRepo = new DeskMessageRepo();

  return db.transaction(async (tx) => {
    for (const dispatcher of SEED_DISPATCHERS) {
      const deskEndpointId = await ensureEndpoint(tx, endpointRepo, {
        id: dispatcher.desk.id,
        userKey: dispatcher.userKey,
        kind: dispatcher.desk.address.startsWith("sip:") ? "sip" : "phone",
        address: dispatcher.desk.address,
        nowIso,
      });
      const cellEndpointId =
        dispatcher.cell === null
          ? null
          : await ensureEndpoint(tx, endpointRepo, {
              id: dispatcher.cell.id,
              userKey: dispatcher.userKey,
              kind: "phone",
              address: dispatcher.cell.address,
              nowIso,
            });
      await dispatcherRepo.upsert(tx, {
        id: dispatcher.id,
        userKey: dispatcher.userKey,
        displayName: dispatcher.displayName,
        laneSet: dispatcher.lanes,
        deskEndpointId,
        cellEndpointId,
        nowIso,
      });
      const current = await dispatcherRepo.findCurrentShift(
        tx,
        dispatcher.id,
        nowIso,
      );
      if (current === null) {
        await dispatcherRepo.setShiftState(tx, {
          dispatcherId: dispatcher.id,
          state: "ON_SHIFT",
          nowIso,
          windowEndIso: toUtcIso(clock.nowMs() + 12 * 60 * 60 * 1000),
          newShiftId: `shift_${dispatcher.id}_seed`,
        });
      }
    }

    let drivers = 0;
    for (const driver of SEED_DRIVERS) {
      const inserted = await driverRepo.insert(tx, {
        id: driver.id,
        phoneE164: driver.phone,
        displayName: driver.name,
        carrier: driver.carrier,
        loadId: driver.loadId,
        lane: driver.lane,
        nowIso,
      });
      drivers += inserted ? 1 : 0;
    }

    let closedHistory = 0;
    for (const entry of SEED_HISTORY) {
      const closedAtMs = clock.nowMs() - entry.handledSeconds * 1000;
      const arrivedAt = toUtcIso(closedAtMs - entry.handledSeconds * 1000);
      const enqueued = await queueRepo.enqueue(tx, {
        id: entry.id,
        callId: `seed-call-${entry.id}`,
        loadId: null,
        driverId: null,
        reason: "broker_dispute",
        summary: "Seeded history for the wait estimate",
        severity: "AMBER",
        arrivedAt,
        nowIso: arrivedAt,
      });
      if (!enqueued) {
        continue;
      }
      await queueRepo.close(tx, {
        itemId: entry.id,
        nowIso: toUtcIso(closedAtMs),
        handledSeconds: entry.handledSeconds,
      });
      await messageRepo.append(tx, {
        id: `msg_${entry.id}`,
        queueItemId: entry.id,
        author: "AGENT",
        body: "Seeded closed item for the wait estimate",
        nowIso: arrivedAt,
      });
      closedHistory += 1;
    }

    return {
      dispatchers: SEED_DISPATCHERS.length,
      drivers,
      closedHistory,
    };
  });
}
