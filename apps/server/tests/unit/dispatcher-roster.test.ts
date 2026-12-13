import { describe, expect, it } from "vitest";
import { FakeClock } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { DispatcherRepo } from "../../src/infra/db/repositories/dispatcher.repo.js";
import { DriverRepo } from "../../src/infra/db/repositories/driver.repo.js";
import { seedDesk } from "../../src/infra/db/seed-desk.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";

const NOW = "2026-12-12T12:00:00.000Z";

async function setup(): Promise<SqliteClient> {
  const db = new SqliteClient(":memory:");
  await runMigrations(db);
  return db;
}

async function seedEndpoint(db: SqliteClient, id: string): Promise<void> {
  await db.execute(
    `INSERT INTO user_endpoints (id, user_key, kind, address, created_at)
     VALUES ($1, 'dispatcher_test', 'sip', $2, $3)`,
    [id, `sip:${id}@desk.example.com`, NOW],
  );
}

describe("dispatcher roster migrations", () => {
  it("rejects a dispatcher that references a missing endpoint", async () => {
    const db = await setup();
    try {
      await expect(
        db.execute(
          `INSERT INTO dispatchers (
             id, user_key, display_name, lane_set, desk_endpoint_id,
             cell_endpoint_id, active_call_id, created_at, updated_at
           ) VALUES ('dsp_1', 'u1', 'Dana', '[]', 'ue_missing', NULL, NULL, $1, $1)`,
          [NOW],
        ),
      ).rejects.toThrow();
    } finally {
      await db.close();
    }
  });

  it("does not allow two drivers to share a phone number", async () => {
    const db = await setup();
    const repo = new DriverRepo();
    try {
      const first = await repo.insert(db, {
        id: "drv_1",
        phoneE164: "+15550002001",
        displayName: "Marcus Hill",
        carrier: null,
        loadId: null,
        lane: null,
        nowIso: NOW,
      });
      const second = await repo.insert(db, {
        id: "drv_2",
        phoneE164: "+15550002001",
        displayName: "Someone Else",
        carrier: null,
        loadId: null,
        lane: null,
        nowIso: NOW,
      });
      expect(first).toBe(true);
      expect(second).toBe(false);
      expect(await repo.listAll(db)).toHaveLength(1);
    } finally {
      await db.close();
    }
  });

  it("resolves only ON_SHIFT dispatchers as on shift", async () => {
    const db = await setup();
    const repo = new DispatcherRepo();
    try {
      await seedEndpoint(db, "ue_1");
      await repo.upsert(db, {
        id: "dsp_1",
        userKey: "u1",
        displayName: "Dana Reed",
        laneSet: ["Northeast"],
        deskEndpointId: "ue_1",
        cellEndpointId: null,
        nowIso: NOW,
      });
      await repo.setShiftState(db, {
        dispatcherId: "dsp_1",
        state: "ON_SHIFT",
        nowIso: NOW,
        windowEndIso: "2026-12-12T20:00:00.000Z",
        newShiftId: "shift_1",
      });
      expect(await repo.listOnShift(db, NOW)).toHaveLength(1);
      await repo.setShiftState(db, {
        dispatcherId: "dsp_1",
        state: "BREAK",
        nowIso: NOW,
        windowEndIso: "2026-12-12T20:00:00.000Z",
        newShiftId: "shift_2",
      });
      expect(await repo.listOnShift(db, NOW)).toHaveLength(0);
    } finally {
      await db.close();
    }
  });

  it("throws on malformed lane JSON instead of defaulting to empty", async () => {
    const db = await setup();
    const repo = new DispatcherRepo();
    try {
      await seedEndpoint(db, "ue_1");
      await db.execute(
        `INSERT INTO dispatchers (
           id, user_key, display_name, lane_set, desk_endpoint_id,
           cell_endpoint_id, active_call_id, created_at, updated_at
         ) VALUES ('dsp_bad', 'u1', 'Bad', 'not-json', 'ue_1', NULL, NULL, $1, $1)`,
        [NOW],
      );
      await expect(repo.findById(db, "dsp_bad")).rejects.toThrow();
    } finally {
      await db.close();
    }
  });
});

describe("seedDesk", () => {
  it("is idempotent and seeds roster, drivers, and closed history", async () => {
    const db = await setup();
    const clock = new FakeClock(NOW);
    try {
      const first = await seedDesk(db, clock);
      expect(first.dispatchers).toBe(2);
      expect(first.drivers).toBe(3);
      expect(first.closedHistory).toBe(3);

      const second = await seedDesk(db, clock);
      expect(second.drivers).toBe(0);
      expect(second.closedHistory).toBe(0);

      const dispatchers = await db.query<{ count: number }>(
        `SELECT COUNT(*) AS count FROM dispatchers`,
      );
      const drivers = await db.query<{ count: number }>(
        `SELECT COUNT(*) AS count FROM drivers`,
      );
      const shifts = await db.query<{ count: number }>(
        `SELECT COUNT(*) AS count FROM dispatcher_shifts`,
      );
      expect(dispatchers[0]?.count).toBe(2);
      expect(drivers[0]?.count).toBe(3);
      expect(shifts[0]?.count).toBe(2);
    } finally {
      await db.close();
    }
  });
});
