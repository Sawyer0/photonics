import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClock, toUtcIso } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { CommandInboxRepo } from "../../src/infra/db/repositories/command-inbox.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import { CommandProcessor } from "../../src/modules/coordinator/command-processor.js";

describe("Durable CommandProcessor", () => {
  let db: SqliteClient;
  let clock: FakeClock;
  let inbox: CommandInboxRepo;

  beforeEach(async () => {
    db = new SqliteClient(":memory:");
    await runMigrations(db);
    clock = new FakeClock("2026-12-02T12:00:00.000Z");
    inbox = new CommandInboxRepo();
  });

  afterEach(async () => {
    await db.close();
  });

  it("enforces per-campaign ordering across competing workers and prevents out-of-order commits", async () => {
    const workerA = new CommandProcessor({
      db,
      clock,
      inbox,
      workerToken: "worker-a",
      leaseTtlMs: 30_000,
    });
    const workerB = new CommandProcessor({
      db,
      clock,
      inbox,
      workerToken: "worker-b",
      leaseTtlMs: 30_000,
    });

    const nowIso = toUtcIso(clock.nowMs());
    await inbox.acceptCommand(db, {
      commandId: "cmd-1",
      campaignId: "cmp-order",
      commandType: "STEP_ONE",
      idempotencyKey: "k-1",
      requestHash: "h-1",
      inputJson: '{"step":1}',
      nowIso,
    });
    await inbox.acceptCommand(db, {
      commandId: "cmd-2",
      campaignId: "cmp-order",
      commandType: "STEP_TWO",
      idempotencyKey: "k-2",
      requestHash: "h-2",
      inputJson: '{"step":2}',
      nowIso,
    });

    // Worker A claims cmd-1
    const claimA = await inbox.claimNextForCampaign(db, {
      campaignId: "cmp-order",
      workerToken: "worker-a",
      nowIso,
      leaseExpiresAt: toUtcIso(clock.nowMs() + 30_000),
    });
    expect(claimA?.command.command_id).toBe("cmd-1");
    expect(claimA?.fencingToken).toBe(1);

    // Worker B cannot claim cmd-2 while cmd-1 is still CLAIMED and unexpired
    const claimB = await inbox.claimNextForCampaign(db, {
      campaignId: "cmp-order",
      workerToken: "worker-b",
      nowIso,
      leaseExpiresAt: toUtcIso(clock.nowMs() + 30_000),
    });
    expect(claimB).toBeNull();

    // Renew lease for worker A
    const renewed = await inbox.renewLease(db, {
      campaignId: "cmp-order",
      commandId: "cmd-1",
      workerToken: "worker-a",
      fencingToken: 1,
      nowIso: toUtcIso(clock.nowMs() + 10_000),
      leaseExpiresAt: toUtcIso(clock.nowMs() + 40_000),
    });
    expect(renewed).toBe(true);

    // Advance clock past renewed lease; worker B takes over cmd-1 with fencingToken 2
    clock.advanceByMs(45_000);
    const takeOver = await inbox.claimNextForCampaign(db, {
      campaignId: "cmp-order",
      workerToken: "worker-b",
      nowIso: toUtcIso(clock.nowMs()),
      leaseExpiresAt: toUtcIso(clock.nowMs() + 30_000),
    });
    expect(takeOver?.command.command_id).toBe("cmd-1");
    expect(takeOver?.fencingToken).toBe(2);

    // Stale worker A fails fencing check
    const staleComplete = await db.transaction((tx) =>
      inbox.verifyFenceAndComplete(tx, {
        commandId: "cmd-1",
        campaignId: "cmp-order",
        workerToken: "worker-a",
        fencingToken: 1,
        resultJson: '{"stale":true}',
        nowIso: toUtcIso(clock.nowMs()),
      }),
    );
    expect(staleComplete).toBe(false);

    // Worker B completes cmd-1, then recovers cmd-2
    const validComplete = await db.transaction((tx) =>
      inbox.verifyFenceAndComplete(tx, {
        commandId: "cmd-1",
        campaignId: "cmp-order",
        workerToken: "worker-b",
        fencingToken: 2,
        resultJson: '{"ok":true}',
        nowIso: toUtcIso(clock.nowMs()),
      }),
    );
    expect(validComplete).toBe(true);

    const executed: string[] = [];
    const recovered = await workerB.recoverPendingCommands(async (cmd) => {
      executed.push(cmd.command_id);
      return { recovered: true };
    });
    expect(recovered).toBe(1);
    expect(executed).toEqual(["cmd-2"]);
    expect(workerA.getWorkerToken()).toBe("worker-a");
  });

  it("preserves synchronous return values and idempotent replay", async () => {
    const processor = new CommandProcessor({
      db,
      clock,
      inbox,
      workerToken: "worker-sync",
    });

    let runCount = 0;
    const first = await processor.execute(
      {
        campaignId: "cmp-sync",
        commandType: "TEST_CMD",
        idempotencyKey: "sync-key-1",
        input: { value: 42 },
      },
      async () => {
        runCount += 1;
        return { answer: 42 };
      },
    );
    expect(first).toEqual({ answer: 42 });
    expect(runCount).toBe(1);

    const replay = await processor.execute(
      {
        campaignId: "cmp-sync",
        commandType: "TEST_CMD",
        idempotencyKey: "sync-key-1",
        input: { value: 42 },
      },
      async () => {
        runCount += 1;
        return { answer: 99 };
      },
    );
    expect(replay).toEqual({ answer: 42 });
    expect(runCount).toBe(1);
  });

  it("fails orphaned commands with no executor so subsequent commands unblock", async () => {
    const processor = new CommandProcessor({
      db,
      clock,
      inbox,
      workerToken: "worker-recovery",
      leaseTtlMs: 30_000,
    });

    const oldIso = toUtcIso(clock.nowMs() - 60_000);
    await inbox.acceptCommand(db, {
      commandId: "cmd-orphan",
      campaignId: "cmp-orphan",
      commandType: "STALE_CMD",
      idempotencyKey: "orphan-key-1",
      requestHash: "h-orphan",
      inputJson: "{}",
      nowIso: oldIso,
    });

    const result = await processor.execute(
      {
        campaignId: "cmp-orphan",
        commandType: "NEW_CMD",
        idempotencyKey: "new-key-1",
        input: { ok: true },
      },
      async () => ({ unblocked: true }),
    );
    expect(result).toEqual({ unblocked: true });

    const orphan = await inbox.getCommandById(db, "cmd-orphan");
    expect(orphan?.status).toBe("FAILED");
    expect(orphan?.error_code).toBe("ORPHANED_COMMAND");
  });
});
