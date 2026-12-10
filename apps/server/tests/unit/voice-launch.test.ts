import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CampaignSpec } from "@swarm-voice/contracts";
import { FakeClock } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import { CommandInboxRepo } from "../../src/infra/db/repositories/command-inbox.repo.js";
import { OutboxRepo } from "../../src/infra/db/repositories/outbox.repo.js";
import { VoiceLaunchService } from "../../src/modules/coordinator/voice-launch.js";

function makeSpec(campaignId: string): CampaignSpec {
  return {
    campaign_id: campaignId,
    plugin_id: "appointment_booking",
    goal: "Book dental cleaning",
    hard_constraints: [],
    ranking_rules: [],
    hitl_policy: {
      ring_timeout_ms: 14000,
      coalesce_window_ms: 2000,
      sms_fallback: true,
      user_phone: '+15559990000',
    },
    targets: [
      {
        id: "t1",
        name: "Smile Dental",
        phone: "+15551112222",
      },
    ],
    max_concurrency: 1,
    fan_in_mode: "FIRST_MATCH" as const,
    commit_authority: "AUTO_COMMIT" as const,
    fan_in_barrier_sec: 30,
  };
}

describe("VoiceLaunchService", () => {
  let db: SqliteClient;
  let clock: FakeClock;
  let inboxRepo: CommandInboxRepo;
  let outboxRepo: OutboxRepo;

  beforeEach(async () => {
    db = new SqliteClient(":memory:");
    await runMigrations(db);
    clock = new FakeClock("2026-12-02T12:00:00.000Z");
    inboxRepo = new CommandInboxRepo();
    outboxRepo = new OutboxRepo();
  });

  afterEach(async () => {
    await db.close();
  });

  it("persists launch intent and single verification call, and launches only on live confirmation", async () => {
    const onLaunchConfirmed = vi.fn().mockResolvedValue({ pin: "4321" });
    const service = new VoiceLaunchService({
      db,
      inboxRepo,
      outboxRepo,
      clock,
      onLaunchConfirmed,
    });

    const submitted = await service.submitVoiceLaunchIntent({
      intentId: "intent-1",
      idempotencyKey: "idem-1",
      spec: makeSpec("camp-vl-1"),
      ownerPhone: "+15559990000",
      fromNumber: "+15550001111",
      twimlUrl: "https://example.com/verify",
      statusCallbackUrl: "https://example.com/status",
    });

    expect(submitted.status).toBe("PENDING_VERIFICATION");
    expect(onLaunchConfirmed).not.toHaveBeenCalled();

    const outboxRows = await outboxRepo.findByCampaign(db, "camp-vl-1");
    expect(outboxRows).toHaveLength(1);
    expect(outboxRows[0]?.effect_type).toBe("DIAL_OWNER_VERIFICATION");

    // Simulate process restart with a fresh service instance
    const restartedService = new VoiceLaunchService({
      db,
      inboxRepo,
      outboxRepo,
      clock,
      onLaunchConfirmed,
    });

    const result = await restartedService.handleVerificationOutcome({
      intentId: "intent-1",
      outcome: "CONFIRMED_DTMF_1",
    });
    expect(result).toEqual({
      intentId: "intent-1",
      launched: true,
      reason: "CONFIRMED_DTMF_1",
      pin: "4321",
    });
    expect(onLaunchConfirmed).toHaveBeenCalledTimes(1);

    const command = await inboxRepo.getByIdempotencyKey(db, "idem-1");
    const durableText = [
      command?.input_json ?? "",
      command?.result_json ?? "",
      JSON.stringify(outboxRows),
    ].join("\n");
    expect(durableText).not.toContain("4321");
  });

  it("does not launch, retry, or accept AMD when verification fails", async () => {
    const onLaunchConfirmed = vi.fn().mockResolvedValue(undefined);
    const service = new VoiceLaunchService({
      db,
      inboxRepo,
      outboxRepo,
      clock,
      onLaunchConfirmed,
    });

    await service.submitVoiceLaunchIntent({
      intentId: "intent-2",
      idempotencyKey: "idem-2",
      spec: makeSpec("camp-vl-2"),
      ownerPhone: "+15559990000",
      fromNumber: "+15550001111",
      twimlUrl: "https://example.com/verify",
      statusCallbackUrl: "https://example.com/status",
    });

    const result = await service.handleVerificationOutcome({
      intentId: "intent-2",
      outcome: "AMD_MACHINE",
    });

    expect(result).toEqual({
      intentId: "intent-2",
      launched: false,
      reason: "AMD_MACHINE",
    });
    expect(onLaunchConfirmed).not.toHaveBeenCalled();

    const outboxRows = await outboxRepo.findByCampaign(db, "camp-vl-2");
    expect(outboxRows).toHaveLength(1);
  });
});
