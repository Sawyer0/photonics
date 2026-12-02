import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClock } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { CampaignRepo } from "../../src/infra/db/repositories/campaign.repo.js";
import { CommandInboxRepo } from "../../src/infra/db/repositories/command-inbox.repo.js";
import { HitlRepo } from "../../src/infra/db/repositories/hitl.repo.js";
import { OutboxRepo } from "../../src/infra/db/repositories/outbox.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";

describe("Durable Coordination Repositories", () => {
  let db: SqliteClient;
  let clock: FakeClock;
  let inbox: CommandInboxRepo;
  let outbox: OutboxRepo;
  let hitl: HitlRepo;
  let campaigns: CampaignRepo;

  beforeEach(async () => {
    db = new SqliteClient(":memory:");
    await runMigrations(db);
    clock = new FakeClock("2026-12-02T12:00:00.000Z");
    inbox = new CommandInboxRepo();
    outbox = new OutboxRepo();
    hitl = new HitlRepo();
    campaigns = new CampaignRepo();
  });

  afterEach(async () => {
    await db.close();
  });

  it("enforces idempotent command acceptance, duplicate replay, conflict, and per-campaign sequencing", async () => {
    const nowIso = clock.now().toISOString();

    const first = await inbox.acceptCommand(db, {
      commandId: "cmd-1",
      campaignId: "cmp-1",
      commandType: "CREATE_CAMPAIGN",
      idempotencyKey: "key-1",
      requestHash: "hash-a",
      inputJson: '{"a":1}',
      nowIso,
    });
    expect(first.status).toBe("ACCEPTED");
    expect(first.command.campaign_seq).toBe(1);

    const dup = await inbox.acceptCommand(db, {
      commandId: "cmd-1-dup",
      campaignId: "cmp-1",
      commandType: "CREATE_CAMPAIGN",
      idempotencyKey: "key-1",
      requestHash: "hash-a",
      inputJson: '{"a":1}',
      nowIso,
    });
    expect(dup.status).toBe("DUPLICATE");
    expect(dup.command.command_id).toBe("cmd-1");

    const conflict = await inbox.acceptCommand(db, {
      commandId: "cmd-1-conflict",
      campaignId: "cmp-1",
      commandType: "CREATE_CAMPAIGN",
      idempotencyKey: "key-1",
      requestHash: "hash-b",
      inputJson: '{"a":2}',
      nowIso,
    });
    expect(conflict.status).toBe("CONFLICT");

    const second = await inbox.acceptCommand(db, {
      commandId: "cmd-2",
      campaignId: "cmp-1",
      commandType: "CANCEL_CAMPAIGN",
      idempotencyKey: "key-2",
      requestHash: "hash-c",
      inputJson: "{}",
      nowIso,
    });
    expect(second.status).toBe("ACCEPTED");
    expect(second.command.campaign_seq).toBe(2);

    const otherCampaign = await inbox.acceptCommand(db, {
      commandId: "cmd-3",
      campaignId: "cmp-2",
      commandType: "CREATE_CAMPAIGN",
      idempotencyKey: "key-3",
      requestHash: "hash-d",
      inputJson: "{}",
      nowIso,
    });
    expect(otherCampaign.status).toBe("ACCEPTED");
    expect(otherCampaign.command.campaign_seq).toBe(1);
  });

  it("fences stale command workers after lease expiration", async () => {
    const t0 = clock.now().toISOString();
    await inbox.acceptCommand(db, {
      commandId: "cmd-1",
      campaignId: "cmp-1",
      commandType: "CREATE_CAMPAIGN",
      idempotencyKey: "key-1",
      requestHash: "hash-a",
      inputJson: "{}",
      nowIso: t0,
    });

    const claim1 = await inbox.claimNextForCampaign(db, {
      campaignId: "cmp-1",
      workerToken: "worker-a",
      nowIso: t0,
      leaseExpiresAt: new Date(clock.nowMs() + 5_000).toISOString(),
    });
    expect(claim1?.fencingToken).toBe(1);

    // Competing worker cannot claim while lease is active
    const blocked = await inbox.claimNextForCampaign(db, {
      campaignId: "cmp-1",
      workerToken: "worker-b",
      nowIso: t0,
      leaseExpiresAt: new Date(clock.nowMs() + 5_000).toISOString(),
    });
    expect(blocked).toBeNull();

    // Advance past lease expiry; worker-b reclaims with fencingToken = 2
    clock.advanceByMs(6_000);
    const t1 = clock.now().toISOString();
    const claim2 = await inbox.claimNextForCampaign(db, {
      campaignId: "cmp-1",
      workerToken: "worker-b",
      nowIso: t1,
      leaseExpiresAt: new Date(clock.nowMs() + 5_000).toISOString(),
    });
    expect(claim2?.fencingToken).toBe(2);

    // Stale worker-a fails fencing check
    const staleComplete = await db.transaction((tx) =>
      inbox.verifyFenceAndComplete(tx, {
        commandId: "cmd-1",
        campaignId: "cmp-1",
        workerToken: "worker-a",
        fencingToken: 1,
        resultJson: "{}",
        nowIso: t1,
      }),
    );
    expect(staleComplete).toBe(false);

    // Current worker-b succeeds
    const validComplete = await db.transaction((tx) =>
      inbox.verifyFenceAndComplete(tx, {
        commandId: "cmd-1",
        campaignId: "cmp-1",
        workerToken: "worker-b",
        fencingToken: 2,
        resultJson: '{"ok":true}',
        nowIso: t1,
      }),
    );
    expect(validComplete).toBe(true);
  });

  it("claims outbox effects, rejects stale claim tokens, and recovers expired claims", async () => {
    const t0 = clock.now().toISOString();
    await db.transaction((tx) =>
      outbox.enqueue(tx, {
        effectId: "eff-1",
        campaignId: "cmp-1",
        targetCallId: "call-1",
        commandId: "cmd-1",
        effectType: "PLACE_CALL",
        payloadJson: '{"to":"+15550001"}',
        nowIso: t0,
      }),
    );

    const claimedA = await outbox.claimPending(db, {
      claimToken: "claim-a",
      nowIso: t0,
      claimExpiresAt: new Date(clock.nowMs() + 5_000).toISOString(),
    });
    expect(claimedA).toHaveLength(1);

    // Concurrent claim returns nothing while active
    const claimedB = await outbox.claimPending(db, {
      claimToken: "claim-b",
      nowIso: t0,
      claimExpiresAt: new Date(clock.nowMs() + 5_000).toISOString(),
    });
    expect(claimedB).toHaveLength(0);

    // Expire claim-a and reclaim with claim-b
    clock.advanceByMs(6_000);
    const t1 = clock.now().toISOString();
    const reclaimedB = await outbox.claimPending(db, {
      claimToken: "claim-b",
      nowIso: t1,
      claimExpiresAt: new Date(clock.nowMs() + 5_000).toISOString(),
    });
    expect(reclaimedB).toHaveLength(1);
    expect(reclaimedB[0]?.attempt_count).toBe(2);

    // Stale claim-a cannot mark dispatched
    const staleMark = await db.transaction((tx) =>
      outbox.markDispatched(tx, {
        effectId: "eff-1",
        claimToken: "claim-a",
        providerRef: "CA123",
        nowIso: t1,
      }),
    );
    expect(staleMark).toBe(false);

    const validMark = await db.transaction((tx) =>
      outbox.markDispatched(tx, {
        effectId: "eff-1",
        claimToken: "claim-b",
        providerRef: "CA123",
        nowIso: t1,
      }),
    );
    expect(validMark).toBe(true);
  });

  it("enforces atomic campaign-level HITL dial lease claims and stale-token fencing", async () => {
    const t0 = clock.now().toISOString();
    await campaigns.create(db, {
      campaign_id: "cmp-1",
      status: "ACTIVE",
      blackboard_version: 1,
      spec_json: "{}",
      blackboard_json: "{}",
      verified_user_facts_json: "{}",
      lock_holder_call_id: null,
      lock_lease_token: null,
      lock_expires_at: null,
      winner_call_id: null,
      confirmation_ref: null,
      created_at: t0,
      updated_at: t0,
    });

    const exp = new Date(clock.nowMs() + 20_000).toISOString();
    const won = await db.transaction((tx) =>
      hitl.claimDialLease(tx, {
        campaignId: "cmp-1",
        leaseToken: "lease-1",
        nowIso: t0,
        expiresAt: exp,
      }),
    );
    expect(won).toBe(true);

    const lost = await db.transaction((tx) =>
      hitl.claimDialLease(tx, {
        campaignId: "cmp-1",
        leaseToken: "lease-2",
        nowIso: t0,
        expiresAt: exp,
      }),
    );
    expect(lost).toBe(false);

    // Advance past 20s lease expiry
    clock.advanceByMs(21_000);
    const t1 = clock.now().toISOString();
    const reclaimed = await db.transaction((tx) =>
      hitl.claimDialLease(tx, {
        campaignId: "cmp-1",
        leaseToken: "lease-2",
        nowIso: t1,
        expiresAt: new Date(clock.nowMs() + 20_000).toISOString(),
      }),
    );
    expect(reclaimed).toBe(true);

    const staleRelease = await db.transaction((tx) =>
      hitl.releaseDialLease(tx, {
        campaignId: "cmp-1",
        leaseToken: "lease-1",
        nowIso: t1,
      }),
    );
    expect(staleRelease).toBe(false);

    const validRelease = await db.transaction((tx) =>
      hitl.releaseDialLease(tx, {
        campaignId: "cmp-1",
        leaseToken: "lease-2",
        nowIso: t1,
      }),
    );
    expect(validRelease).toBe(true);
  });
});
