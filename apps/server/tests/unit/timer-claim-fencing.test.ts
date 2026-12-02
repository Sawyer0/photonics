import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClock } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { TimerRepo } from "../../src/infra/db/repositories/timer.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";

describe("Timer claim recovery and fencing", () => {
  let db: SqliteClient;
  let clock: FakeClock;
  let timerRepo: TimerRepo;

  beforeEach(async () => {
    db = new SqliteClient(":memory:");
    await runMigrations(db);
    clock = new FakeClock("2026-12-02T12:00:00.000Z");
    timerRepo = new TimerRepo();
  });

  afterEach(async () => {
    await db.close();
  });

  it("reclaims abandoned claims after expiry and fences stale workers", async () => {
    const nowIso = clock.now().toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO campaigns (
          campaign_id, status, spec_json, blackboard_json, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6)`,
        ["camp-1", "ACTIVE", "{}", "{}", nowIso, nowIso],
      );
      await timerRepo.schedule(tx, {
        timer_id: "timer-1",
        campaign_id: "camp-1",
        target_call_id: null,
        timer_type: "HITL_RING_TIMEOUT",
        payload_json: "{}",
        fire_at: nowIso,
        status: "PENDING",
        claimed_at: null,
        created_at: nowIso,
      });
    });

    const firstExpiry = new Date(clock.nowMs() + 30_000).toISOString();
    const firstClaim = await timerRepo.claimDueTimers(db, nowIso, firstExpiry, 10);
    expect(firstClaim).toHaveLength(1);
    const staleToken = firstClaim[0]?.claim_token;
    expect(typeof staleToken).toBe("string");

    // Advance past claim_expires_at; second worker reclaims the timer
    clock.advanceByMs(31_000);
    const laterIso = clock.now().toISOString();
    const secondExpiry = new Date(clock.nowMs() + 30_000).toISOString();
    const secondClaim = await timerRepo.claimDueTimers(db, laterIso, secondExpiry, 10);
    expect(secondClaim).toHaveLength(1);
    const freshToken = secondClaim[0]?.claim_token;
    expect(freshToken).toBeDefined();
    expect(freshToken).not.toBe(staleToken);

    // Stale worker cannot markFired or releaseClaim with the old token
    const staleFired = await db.transaction(async (tx) => {
      return timerRepo.markFired(tx, "timer-1", staleToken ?? undefined);
    });
    expect(staleFired).toBe(false);

    const staleReleased = await db.transaction(async (tx) => {
      return timerRepo.releaseClaim(tx, "timer-1", staleToken ?? undefined);
    });
    expect(staleReleased).toBe(false);

    // Fresh worker can markFired with the current token
    const freshFired = await db.transaction(async (tx) => {
      return timerRepo.markFired(tx, "timer-1", freshToken ?? undefined);
    });
    expect(freshFired).toBe(true);
  });
});
