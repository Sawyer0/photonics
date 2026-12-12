import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClock } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { HitlRepo } from "../../src/infra/db/repositories/hitl.repo.js";
import { HitlDialRepo } from "../../src/infra/db/repositories/hitl-dial.repo.js";
import { TimerRepo } from "../../src/infra/db/repositories/timer.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import type { Logger } from "../../src/infra/logger.js";
import { HitlEscalatorService } from "../../src/modules/hitl-escalator/hitl-escalator.service.js";
import { createMockTwilio } from "../harness/hitl-escalator-harness.js";

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child: () => silentLogger,
} as unknown as Logger;

describe("HITL durable recovery and campaign dial lease", () => {
  let db: SqliteClient;
  let clock: FakeClock;
  let hitlRepo: HitlRepo;
  let hitlDialRepo: HitlDialRepo;
  let timerRepo: TimerRepo;

  beforeEach(async () => {
    db = new SqliteClient(":memory:");
    await runMigrations(db);
    clock = new FakeClock("2026-12-02T12:00:00.000Z");
    hitlRepo = new HitlRepo();
    hitlDialRepo = new HitlDialRepo();
    timerRepo = new TimerRepo();

    const nowIso = clock.now().toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO campaigns (
          campaign_id, status, spec_json, blackboard_json, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6)`,
        ["camp-hitl", "ACTIVE", "{}", "{}", nowIso, nowIso],
      );
      await tx.execute(
        `INSERT INTO call_checkpoints (
          target_call_id, campaign_id, target_id, target_name, target_phone, status,
          conference_name, twilio_call_sid, attempt_count, checkpoint_json, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          "call-1",
          "camp-hitl",
          "target-1",
          "Biz A",
          "+15550000001",
          "CONNECTED",
          "CF_1",
          "CA_BIZ_1",
          1,
          "{}",
          nowIso,
          nowIso,
        ],
      );
      await tx.execute(
        `INSERT INTO call_checkpoints (
          target_call_id, campaign_id, target_id, target_name, target_phone, status,
          conference_name, twilio_call_sid, attempt_count, checkpoint_json, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          "call-2",
          "camp-hitl",
          "target-2",
          "Biz B",
          "+15550000002",
          "CONNECTED",
          "CF_2",
          "CA_BIZ_2",
          1,
          "{}",
          nowIso,
          nowIso,
        ],
      );
    });
  });

  afterEach(async () => {
    await db.close();
  });

  it("recovers active HITL dial across service restart and unholds all waiting legs", async () => {
    const twilio = createMockTwilio();
    const emitted: unknown[] = [];
    const verifiedFacts: unknown[] = [];
    const coordinator = {
      emitEvent: async (event: unknown) => {
        emitted.push(event);
      },
      applyVerifiedUserFacts: async (_campaignId: string, facts: Record<string, unknown>) => {
        verifiedFacts.push(facts);
      },
      checkpointAwaitingUserInfo: async () => {},
    };

    const serviceBeforeRestart = new HitlEscalatorService({
      clock,
      db,
      hitlRepo,
      hitlDialRepo,
      timerRepo,
      twilio,
      coordinator,
      logger: silentLogger,
      fromNumber: "+15550009999",
      twimlBaseUrl: "https://example.test",
      statusCallbackUrl: "https://example.test/status",
    });

    const first = await serviceBeforeRestart.escalate({
      campaignId: "camp-hitl",
      targetCallId: "call-1",
      conferenceSid: "CF_1",
      businessCallSid: "CA_BIZ_1",
      userEndpoint: "+15551112222",
      allowHoldAndCallUser: true,
      missingFactKeys: ["vin"],
      questionForUser: "What is your VIN?",
    });
    expect(first.dialInitiated).toBe(true);

    const second = await serviceBeforeRestart.escalate({
      campaignId: "camp-hitl",
      targetCallId: "call-2",
      conferenceSid: "CF_2",
      businessCallSid: "CA_BIZ_2",
      userEndpoint: "+15551112222",
      allowHoldAndCallUser: true,
      missingFactKeys: ["vin"],
      questionForUser: "What is your VIN?",
    });
    expect(second.dialInitiated).toBe(false);
    expect(second.coalesced).toBe(true);
    expect(twilio.calls.dialUserHitl).toBe(1);

    // Simulate process restart with a brand new HitlEscalatorService instance
    const serviceAfterRestart = new HitlEscalatorService({
      clock,
      db,
      hitlRepo,
      hitlDialRepo,
      timerRepo,
      twilio,
      coordinator,
      logger: silentLogger,
      fromNumber: "+15550009999",
      twimlBaseUrl: "https://example.test",
      statusCallbackUrl: "https://example.test/status",
    });

    await serviceAfterRestart.handleUserAnswered("camp-hitl", { vin: "1HGCM82633A" });
    expect(verifiedFacts).toEqual([{ vin: "1HGCM82633A" }]);
    expect(twilio.calls.cancelCall).toHaveLength(1);
    const unholds = twilio.calls.hold.filter((c) => c.hold === false);
    expect(unholds).toHaveLength(2);
  });

  it("falls back to Control Room on ring timeout without SMS or second dial, and fences stale lease", async () => {
    const twilio = createMockTwilio();
    const checkpoints: unknown[] = [];
    const coordinator = {
      emitEvent: async () => {},
      applyVerifiedUserFacts: async () => {},
      checkpointAwaitingUserInfo: async (input: unknown) => {
        checkpoints.push(input);
      },
    };

    const service = new HitlEscalatorService({
      clock,
      db,
      hitlRepo,
      hitlDialRepo,
      timerRepo,
      twilio,
      coordinator,
      logger: silentLogger,
      fromNumber: "+15550009999",
      twimlBaseUrl: "https://example.test",
      statusCallbackUrl: "https://example.test/status",
    });

    await service.escalate({
      campaignId: "camp-hitl",
      targetCallId: "call-1",
      conferenceSid: "CF_1",
      businessCallSid: "CA_BIZ_1",
      userEndpoint: "+15551112222",
      allowHoldAndCallUser: true,
      missingFactKeys: ["vin"],
      questionForUser: "What is your VIN?",
    });

    // Stale-owner fencing: releasing with wrong token fails
    const staleRelease = await db.transaction(async (tx) =>
      hitlRepo.releaseDialLease(tx, {
        campaignId: "camp-hitl",
        leaseToken: "stale-token",
        nowIso: clock.now().toISOString(),
      }),
    );
    expect(staleRelease).toBe(false);

    clock.advanceByMs(15_000);
    const timedOut = await service.checkRingTimeout("camp-hitl");
    expect(timedOut).toBe(true);
    expect(checkpoints).toHaveLength(1);
    expect(twilio.calls.sendSms).toHaveLength(0);
    expect(twilio.calls.dialUserHitl).toBe(1);
  });
});
