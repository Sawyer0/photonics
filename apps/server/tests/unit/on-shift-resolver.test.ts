import { describe, expect, it } from "vitest";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { DispatcherRepo } from "../../src/infra/db/repositories/dispatcher.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import { resolveOnShiftDispatcher } from "../../src/modules/dispatcher-desk/on-shift-resolver.js";

const NOW = "2026-12-12T12:00:00.000Z";

async function addDispatcher(
  db: SqliteClient,
  repo: DispatcherRepo,
  params: {
    readonly id: string;
    readonly lanes: readonly string[];
    readonly state: "ON_SHIFT" | "OFF_SHIFT" | "BREAK";
    readonly createdAt: string;
  },
): Promise<void> {
  await repo.upsert(db, {
    id: params.id,
    userKey: params.id,
    displayName: params.id,
    laneSet: params.lanes,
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

async function setup() {
  const db = new SqliteClient(":memory:");
  await runMigrations(db);
  return { db, deps: { dispatcherRepo: new DispatcherRepo() } };
}

describe("resolveOnShiftDispatcher", () => {
  it("prefers a lane match over another on-shift dispatcher", async () => {
    const { db, deps } = await setup();
    try {
      await addDispatcher(db, deps.dispatcherRepo, { id: "d1", lanes: ["West"], state: "ON_SHIFT", createdAt: "2026-12-12T08:00:00.000Z" });
      await addDispatcher(db, deps.dispatcherRepo, { id: "d2", lanes: ["Northeast"], state: "ON_SHIFT", createdAt: "2026-12-12T09:00:00.000Z" });
      const result = await resolveOnShiftDispatcher(db, deps, { lane: "Northeast", nowIso: NOW });
      expect(result.kind).toBe("DISPATCHER");
      expect(result.kind === "DISPATCHER" ? result.dispatcher.id : null).toBe("d2");
    } finally {
      await db.close();
    }
  });

  it("returns NONE when no dispatcher is on shift", async () => {
    const { db, deps } = await setup();
    try {
      await addDispatcher(db, deps.dispatcherRepo, { id: "d1", lanes: ["West"], state: "OFF_SHIFT", createdAt: "2026-12-12T08:00:00.000Z" });
      const result = await resolveOnShiftDispatcher(db, deps, { lane: "West", nowIso: NOW });
      expect(result).toEqual({ kind: "NONE", reason: "NO_DISPATCHER_ON_SHIFT" });
    } finally {
      await db.close();
    }
  });
});
