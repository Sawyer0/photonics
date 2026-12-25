import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeClock, toUtcIso } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import { OutboxRepo } from "../../src/infra/db/repositories/outbox.repo.js";
import { OutboxDispatcher } from "../../src/modules/coordinator/outbox-dispatcher.js";
import type { TwilioGateway } from "../../src/infra/twilio/twilio-gateway.js";

function createMockTwilioGateway(): TwilioGateway {
  return {
    dialConferenceTarget: vi.fn().mockResolvedValue({ callSid: "CA_conf_1" }),
    attachAiParticipant: vi.fn().mockResolvedValue({ callSid: "CA_ai_1" }),
    dialUserHitl: vi.fn().mockResolvedValue({ callSid: "CA_hitl_1" }),
    setParticipantHold: vi.fn().mockResolvedValue(undefined),
    setParticipantMuted: vi.fn().mockResolvedValue(undefined),
    completeConference: vi.fn().mockResolvedValue(undefined),
    bridgeUserTakeover: vi.fn().mockResolvedValue({ participantCallSid: "CA_takeover_1" }),
    disconnectParticipant: vi.fn().mockResolvedValue(undefined),
    sendSms: vi.fn().mockResolvedValue(undefined),
    cancelCall: vi.fn().mockResolvedValue(undefined),
    redirectCall: vi.fn().mockResolvedValue(undefined),
    listConferenceParticipants: vi.fn().mockResolvedValue([]),
    mintVoiceToken: vi.fn().mockReturnValue("token"),
  };
}

describe("OutboxDispatcher", () => {
  let db: SqliteClient;
  let clock: FakeClock;
  let outboxRepo: OutboxRepo;
  let twilio: TwilioGateway;
  let tokenSeq: number;

  beforeEach(async () => {
    db = new SqliteClient(":memory:");
    await runMigrations(db);
    clock = new FakeClock("2026-12-02T12:00:00.000Z");
    outboxRepo = new OutboxRepo();
    twilio = createMockTwilioGateway();
    tokenSeq = 0;
  });

  afterEach(async () => {
    await db.close();
  });

  it("dispatches voice effects after commit and records provider_ref", async () => {
    const nowIso = toUtcIso(clock.nowMs());
    await db.transaction(async (tx) => {
      await outboxRepo.enqueue(tx, {
        effectId: "eff-1",
        campaignId: "camp-1",
        targetCallId: "camp-1:t1",
        commandId: "cmd-1",
        effectType: "DIAL_CONFERENCE_TARGET",
        payloadJson: JSON.stringify({
          to: "+15551112222",
          from: "+15550001111",
          conferenceName: "conf_camp-1_t1",
          statusCallbackUrl: "https://example.com/status",
          twimlUrl: "https://example.com/conf",
          aiTwimlUrl: "https://example.com/ai",
        }),
        nowIso,
      });
    });

    const dispatcher = new OutboxDispatcher({
      db,
      outboxRepo,
      clock,
      twilioGateway: twilio,
      generateToken: () => `tok-${++tokenSeq}`,
    });

    const summary = await dispatcher.dispatchPending();
    expect(summary).toEqual({
      claimed: 1,
      dispatched: 1,
      unresolved: 0,
      failed: 0,
    });

    const row = await outboxRepo.findById(db, "eff-1");
    expect(row?.status).toBe("DISPATCHED");
    expect(row?.provider_ref).toBe("CA_conf_1");
    expect(twilio.sendSms).not.toHaveBeenCalled();
  });

  it("marks one-attempt verification effect UNRESOLVED on re-claim without blind redelivery", async () => {
    const nowIso = toUtcIso(clock.nowMs());
    await db.transaction(async (tx) => {
      await outboxRepo.enqueue(tx, {
        effectId: "eff-verify-1",
        campaignId: "camp-2",
        targetCallId: null,
        commandId: "cmd-2",
        effectType: "DIAL_OWNER_VERIFICATION",
        payloadJson: JSON.stringify({
          to: "+15559990000",
          from: "+15550001111",
          twimlUrl: "https://example.com/verify",
          statusCallbackUrl: "https://example.com/status",
        }),
        nowIso,
      });
    });

    // Simulate worker 1 claiming and crashing before recording outcome
    await outboxRepo.claimPending(db, {
      claimToken: "crashed-worker",
      nowIso,
      claimExpiresAt: toUtcIso(clock.nowMs() + 1_000),
    });

    // Advance clock past claim expiry
    clock.advanceByMs(2_000);

    const unresolvedRows: string[] = [];
    const dispatcher = new OutboxDispatcher({
      db,
      outboxRepo,
      clock,
      twilioGateway: twilio,
      generateToken: () => `tok-${++tokenSeq}`,
      onUnresolvedEffect: (row) => {
        unresolvedRows.push(row.effect_id);
      },
    });

    const summary = await dispatcher.dispatchPending();
    expect(summary).toEqual({
      claimed: 1,
      dispatched: 0,
      unresolved: 1,
      failed: 0,
    });
    expect(twilio.dialUserHitl).not.toHaveBeenCalled();
    expect(unresolvedRows).toEqual(["eff-verify-1"]);

    // Callback reconciliation resolves UNRESOLVED -> DISPATCHED
    const reconciled = await dispatcher.reconcileCallback({
      effectId: "eff-verify-1",
      providerRef: "CA_reconciled_1",
      status: "DISPATCHED",
      errorMessage: null,
    });
    expect(reconciled).toBe(true);
    const row = await outboxRepo.findById(db, "eff-verify-1");
    expect(row?.status).toBe("DISPATCHED");
    expect(row?.provider_ref).toBe("CA_reconciled_1");
  });
});
