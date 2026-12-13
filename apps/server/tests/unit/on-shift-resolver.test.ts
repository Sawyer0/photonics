import { describe, expect, it } from "vitest";
import type { EndpointKind } from "@swarm-voice/contracts";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { DispatcherRepo } from "../../src/infra/db/repositories/dispatcher.repo.js";
import { UserEndpointRepo } from "../../src/infra/db/repositories/user-endpoint.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import {
  resolveOnShiftDispatcher,
  type OnShiftResolverDeps,
} from "../../src/modules/dispatcher-desk/on-shift-resolver.js";

const NOW = "2026-12-12T12:00:00.000Z";

async function addEndpoint(
  db: SqliteClient,
  id: string,
  userKey: string,
  address: string,
  kind: EndpointKind = "sip",
): Promise<void> {
  await db.execute(
    `INSERT INTO user_endpoints (id, user_key, kind, address, created_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [id, userKey, kind, address, NOW],
  );
}

async function addDispatcher(
  db: SqliteClient,
  repo: DispatcherRepo,
  params: {
    readonly id: string;
    readonly userKey: string;
    readonly lanes: readonly string[];
    readonly deskId: string;
    readonly cellId: string | null;
    readonly state: "ON_SHIFT" | "OFF_SHIFT" | "BREAK";
    readonly createdAt: string;
  },
): Promise<void> {
  await repo.upsert(db, {
    id: params.id,
    userKey: params.userKey,
    displayName: params.id,
    laneSet: params.lanes,
    deskEndpointId: params.deskId,
    cellEndpointId: params.cellId,
    nowIso: params.createdAt,
  });
  await repo.setShiftState(db, {
    dispatcherId: params.id,
    state: params.state,
    nowIso: NOW,
    windowEndIso: "2026-12-12T20:00:00.000Z",
    newShiftId: `shift_${params.id}`,
  });
}

async function setup(): Promise<{
  db: SqliteClient;
  deps: OnShiftResolverDeps;
}> {
  const db = new SqliteClient(":memory:");
  await runMigrations(db);
  return {
    db,
    deps: { dispatcherRepo: new DispatcherRepo(), userEndpointRepo: new UserEndpointRepo() },
  };
}

describe("resolveOnShiftDispatcher", () => {
  it("prefers a lane match over another on-shift dispatcher", async () => {
    const { db, deps } = await setup();
    try {
      await addEndpoint(db, "ue_west", "d1", "sip:west@desk.example.com");
      await addEndpoint(db, "ue_ne", "d2", "sip:ne@desk.example.com");
      await addDispatcher(db, deps.dispatcherRepo, {
        id: "d1", userKey: "d1", lanes: ["West"], deskId: "ue_west", cellId: null,
        state: "ON_SHIFT", createdAt: "2026-12-12T08:00:00.000Z",
      });
      await addDispatcher(db, deps.dispatcherRepo, {
        id: "d2", userKey: "d2", lanes: ["Northeast"], deskId: "ue_ne", cellId: null,
        state: "ON_SHIFT", createdAt: "2026-12-12T09:00:00.000Z",
      });
      const result = await resolveOnShiftDispatcher(db, deps, {
        lane: "Northeast",
        nowIso: NOW,
      });
      expect(result.kind).toBe("DISPATCHER");
      expect(result.kind === "DISPATCHER" ? result.dispatcher.id : null).toBe("d2");
    } finally {
      await db.close();
    }
  });

  it("falls back to any on-shift dispatcher when the lane is uncovered", async () => {
    const { db, deps } = await setup();
    try {
      await addEndpoint(db, "ue_west", "d1", "sip:west@desk.example.com");
      await addDispatcher(db, deps.dispatcherRepo, {
        id: "d1", userKey: "d1", lanes: ["West"], deskId: "ue_west", cellId: null,
        state: "ON_SHIFT", createdAt: "2026-12-12T08:00:00.000Z",
      });
      const result = await resolveOnShiftDispatcher(db, deps, {
        lane: "Southeast",
        nowIso: NOW,
      });
      expect(result.kind).toBe("DISPATCHER");
    } finally {
      await db.close();
    }
  });

  it("returns a typed no-shift answer instead of dialing a dead line", async () => {
    const { db, deps } = await setup();
    try {
      await addEndpoint(db, "ue_1", "d1", "sip:one@desk.example.com");
      await addDispatcher(db, deps.dispatcherRepo, {
        id: "d1", userKey: "d1", lanes: ["West"], deskId: "ue_1", cellId: null,
        state: "OFF_SHIFT", createdAt: "2026-12-12T08:00:00.000Z",
      });
      const result = await resolveOnShiftDispatcher(db, deps, { nowIso: NOW });
      expect(result).toEqual({ kind: "NONE", reason: "NO_DISPATCHER_ON_SHIFT" });
    } finally {
      await db.close();
    }
  });

  it("uses cell fallback only when the preference selects it", async () => {
    const { db, deps } = await setup();
    try {
      await addEndpoint(db, "ue_desk", "d1", "sip:desk@desk.example.com");
      await addEndpoint(db, "ue_cell", "d1", "+15550001001", "phone");
      await addDispatcher(db, deps.dispatcherRepo, {
        id: "d1", userKey: "d1", lanes: ["West"], deskId: "ue_desk",
        cellId: "ue_cell", state: "ON_SHIFT", createdAt: "2026-12-12T08:00:00.000Z",
      });

      const deskFirst = await resolveOnShiftDispatcher(db, deps, { nowIso: NOW });
      expect(deskFirst.kind === "DISPATCHER" ? deskFirst.endpoint.target : null).toBe("DESK");

      await deps.userEndpointRepo.setPrimaryEndpoint(db, {
        userKey: "d1",
        endpointId: "ue_cell",
        nowIso: NOW,
      });
      const cellFirst = await resolveOnShiftDispatcher(db, deps, { nowIso: NOW });
      expect(cellFirst.kind === "DISPATCHER" ? cellFirst.endpoint.target : null).toBe("CELL");
    } finally {
      await db.close();
    }
  });
});
