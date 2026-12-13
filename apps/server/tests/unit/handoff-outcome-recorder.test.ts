import { describe, expect, it, vi } from "vitest";
import { FakeClock } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { DispatcherHandoffRepo } from "../../src/infra/db/repositories/dispatcher-handoff.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import {
  HandoffOutcomeRecorder,
  type HandoffDeskLifecycle,
} from "../../src/modules/hitl-escalator/handoff-outcome-recorder.js";
import { createMockLogger } from "../harness/channel-router-test-harness.js";

const NOW = "2026-12-12T12:00:00.000Z";

async function setup(lifecycle: HandoffDeskLifecycle): Promise<{
  db: SqliteClient;
  recorder: HandoffOutcomeRecorder;
  endCall: ReturnType<typeof vi.fn>;
}> {
  const db = new SqliteClient(":memory:");
  await runMigrations(db);
  const handoffRepo = new DispatcherHandoffRepo();
  await handoffRepo.claim(db, {
    handoffId: "ho_1",
    campaignId: "cmp_1",
    targetCallId: "call_1",
    businessCallSid: "CA_business",
    escalationReason: "breakdown",
    mode: "studio",
    payloadJson: "{}",
    nowIso: NOW,
  });
  const endCall = vi.fn(async () => undefined);
  const recorder = new HandoffOutcomeRecorder({
    clock: new FakeClock(NOW),
    db,
    handoffRepo,
    coordinator: {
      emitEvent: vi.fn(async () => undefined),
      endCall,
    },
    logger: createMockLogger(),
    deskLifecycle: lifecycle,
  });
  return { db, recorder, endCall };
}

describe("HandoffOutcomeRecorder desk lifecycle", () => {
  it("requeues the desk item on timeout instead of ending the call", async () => {
    const handleTimeoutForCall = vi.fn(async () => ({ requeued: true }));
    const { db, recorder, endCall } = await setup({ handleTimeoutForCall });
    try {
      const resolved = await recorder.recordOutcome({
        handoffId: "ho_1",
        campaignId: "cmp_1",
        targetCallId: "call_1",
        dispatcherOutcome: "TIMED_OUT",
      });
      expect(resolved).toBe(true);
      expect(handleTimeoutForCall).toHaveBeenCalledWith("call_1");
      expect(endCall).not.toHaveBeenCalled();
    } finally {
      await db.close();
    }
  });

  it("falls back to the terminal checkpoint when nothing was requeued", async () => {
    const { db, recorder, endCall } = await setup({
      handleTimeoutForCall: async () => ({ requeued: false }),
    });
    try {
      await recorder.recordOutcome({
        handoffId: "ho_1",
        campaignId: "cmp_1",
        targetCallId: "call_1",
        dispatcherOutcome: "TIMED_OUT",
      });
      expect(endCall).toHaveBeenCalledTimes(1);
    } finally {
      await db.close();
    }
  });

  it("closes the desk item when the handoff is answered", async () => {
    const handleAnsweredForCall = vi.fn(async () => undefined);
    const { db, recorder } = await setup({
      handleTimeoutForCall: async () => ({ requeued: false }),
      handleAnsweredForCall,
    });
    try {
      await recorder.recordOutcome({
        handoffId: "ho_1",
        campaignId: "cmp_1",
        targetCallId: "call_1",
        dispatcherOutcome: "ANSWERED",
      });
      expect(handleAnsweredForCall).toHaveBeenCalledWith("call_1");
    } finally {
      await db.close();
    }
  });
});
