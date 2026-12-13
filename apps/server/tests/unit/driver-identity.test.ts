import { describe, expect, it } from "vitest";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { DriverRepo } from "../../src/infra/db/repositories/driver.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import {
  NEW_DRIVER_PROFILE,
  maskPhoneNumber,
  resolveDriverIdentity,
} from "../../src/modules/channel-router/driver-identity.js";

const NOW = "2026-12-12T12:00:00.000Z";

async function setup(): Promise<{ db: SqliteClient; repo: DriverRepo }> {
  const db = new SqliteClient(":memory:");
  await runMigrations(db);
  const repo = new DriverRepo();
  await repo.insert(db, {
    id: "drv_marcus",
    phoneE164: "+15550002001",
    displayName: "Marcus Hill",
    carrier: "Hill Freight",
    loadId: "LD-4412",
    lane: "Northeast",
    nowIso: NOW,
  });
  return { db, repo };
}

describe("resolveDriverIdentity", () => {
  it("matches a rostered number exactly", async () => {
    const { db, repo } = await setup();
    try {
      const identity = await resolveDriverIdentity(db, repo, "+15550002001");
      expect(identity.kind).toBe("KNOWN");
      expect(identity.profile.displayName).toBe("Marcus Hill");
      expect(identity.profile.loadId).toBe("LD-4412");
      expect(identity.profile.lane).toBe("Northeast");
    } finally {
      await db.close();
    }
  });

  it("matches the same number across formatting variants", async () => {
    const { db, repo } = await setup();
    try {
      for (const raw of ["+1 (555) 000-2001", "15550002001", " +1-555-000-2001 "]) {
        const identity = await resolveDriverIdentity(db, repo, raw);
        expect(identity.kind).toBe("KNOWN");
        expect(identity.profile.id).toBe("drv_marcus");
      }
    } finally {
      await db.close();
    }
  });

  it("returns the default profile for an unrostered number", async () => {
    const { db, repo } = await setup();
    try {
      const identity = await resolveDriverIdentity(db, repo, "+15550009999");
      expect(identity.kind).toBe("UNKNOWN");
      expect(identity.profile).toEqual(NEW_DRIVER_PROFILE);
    } finally {
      await db.close();
    }
  });

  it("treats a malformed number as unknown and masks the hint", async () => {
    const { db, repo } = await setup();
    try {
      const identity = await resolveDriverIdentity(db, repo, "not-a-number");
      expect(identity.kind).toBe("UNKNOWN");
      expect(identity.profile).toEqual(NEW_DRIVER_PROFILE);
      expect(identity.kind === "UNKNOWN" ? identity.maskedHint : null).toBe(
        "unknown",
      );
      expect(maskPhoneNumber("+15550002001")).toBe("***2001");
    } finally {
      await db.close();
    }
  });

  it("treats a SIP caller as unknown rather than a driver", async () => {
    const { db, repo } = await setup();
    try {
      const identity = await resolveDriverIdentity(
        db,
        repo,
        "sip:marcus@desk.example.com",
      );
      expect(identity.kind).toBe("UNKNOWN");
    } finally {
      await db.close();
    }
  });
});
