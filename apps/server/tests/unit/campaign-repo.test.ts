import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClock } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { CampaignRepo } from "../../src/infra/db/repositories/campaign.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";

describe("CampaignRepo & Migrations (SQLite)", () => {
  let db: SqliteClient;
  let repo: CampaignRepo;
  let clock: FakeClock;

  beforeEach(async () => {
    db = new SqliteClient(":memory:");
    await runMigrations(db);
    repo = new CampaignRepo();
    clock = new FakeClock("2026-12-02T12:00:00.000Z");
  });

  afterEach(async () => {
    await db.close();
  });

  it("creates all 9 tables and is idempotent on re-run", async () => {
    await runMigrations(db);
    const tables = await db.query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    const names = tables.map((t) => t.name);
    expect(names).toContain("campaigns");
    expect(names).toContain("call_checkpoints");
    expect(names).toContain("campaign_events");
    expect(names).toContain("hitl_escalations");
    expect(names).toContain("hitl_escalation_waiters");
    expect(names).toContain("scheduled_timers");
    expect(names).toContain("webhook_idempotency");
    expect(names).toContain("caller_id_routes");
    expect(names).toContain("suppressions");
  });

  it("acquires CAS commit lock, rejects stale version, and reclaims expired lock", async () => {
    const nowIso = clock.now().toISOString();
    await repo.create(db, {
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
      created_at: nowIso,
      updated_at: nowIso,
    });

    // Stale version fails
    const stale = await repo.acquireCommitLock(db, {
      campaignId: "cmp-1",
      callId: "call-1",
      leaseToken: "lease-1",
      lockExpiresAtIso: "2026-12-02T12:00:45.000Z",
      nowIso,
      expectedBlackboardVersion: 99,
    });
    expect(stale).toBeNull();

    // Valid CAS succeeds
    const locked = await repo.acquireCommitLock(db, {
      campaignId: "cmp-1",
      callId: "call-1",
      leaseToken: "lease-1",
      lockExpiresAtIso: "2026-12-02T12:00:45.000Z",
      nowIso,
      expectedBlackboardVersion: 1,
    });
    expect(locked?.status).toBe("LOCKED");
    expect(locked?.blackboard_version).toBe(2);
    expect(locked?.lock_holder_call_id).toBe("call-1");

    // Contested active lock fails before expiry
    clock.advanceByMs(10_000);
    const contested = await repo.acquireCommitLock(db, {
      campaignId: "cmp-1",
      callId: "call-2",
      leaseToken: "lease-2",
      lockExpiresAtIso: "2026-12-02T12:00:55.000Z",
      nowIso: clock.now().toISOString(),
      expectedBlackboardVersion: 2,
    });
    expect(contested).toBeNull();

    // Expired lock reclaim succeeds
    clock.advanceByMs(40_000); // 50s total > 45s lease
    const reclaimed = await repo.acquireCommitLock(db, {
      campaignId: "cmp-1",
      callId: "call-2",
      leaseToken: "lease-2",
      lockExpiresAtIso: "2026-12-02T12:01:35.000Z",
      nowIso: clock.now().toISOString(),
      expectedBlackboardVersion: 2,
    });
    expect(reclaimed?.status).toBe("LOCKED");
    expect(reclaimed?.lock_holder_call_id).toBe("call-2");
    expect(reclaimed?.lock_lease_token).toBe("lease-2");
    expect(reclaimed?.blackboard_version).toBe(3);
  });

  it("rejects zombie confirmCommit and commits valid lease", async () => {
    const nowIso = clock.now().toISOString();
    await repo.create(db, {
      campaign_id: "cmp-2",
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
      created_at: nowIso,
      updated_at: nowIso,
    });

    await repo.acquireCommitLock(db, {
      campaignId: "cmp-2",
      callId: "call-1",
      leaseToken: "lease-1",
      lockExpiresAtIso: "2026-12-02T12:00:45.000Z",
      nowIso,
      expectedBlackboardVersion: 1,
    });

    // Wrong lease token rejected
    const wrongToken = await repo.confirmCommit(db, {
      campaignId: "cmp-2",
      holderCallId: "call-1",
      winnerCallId: "call-1",
      confirmationRef: "CONF-1",
      leaseToken: "zombie-lease",
      nowIso,
    });
    expect(wrongToken).toBeNull();

    // Wrong holder call id rejected even with valid lease token
    const wrongHolder = await repo.confirmCommit(db, {
      campaignId: "cmp-2",
      holderCallId: "call-2",
      winnerCallId: "call-2",
      confirmationRef: "CONF-1",
      leaseToken: "lease-1",
      nowIso,
    });
    expect(wrongHolder).toBeNull();

    // Expired lease rejected
    const expired = await repo.confirmCommit(db, {
      campaignId: "cmp-2",
      holderCallId: "call-1",
      winnerCallId: "call-1",
      confirmationRef: "CONF-1",
      leaseToken: "lease-1",
      nowIso: "2026-12-02T12:00:45.000Z",
    });
    expect(expired).toBeNull();

    // Valid lease commits and clears lock fields
    const booked = await repo.confirmCommit(db, {
      campaignId: "cmp-2",
      holderCallId: "call-1",
      winnerCallId: "call-1",
      confirmationRef: "CONF-1",
      leaseToken: "lease-1",
      nowIso: "2026-12-02T12:00:30.000Z",
    });
    expect(booked?.status).toBe("BOOKED");
    expect(booked?.winner_call_id).toBe("call-1");
    expect(booked?.confirmation_ref).toBe("CONF-1");
    expect(booked?.lock_holder_call_id).toBeNull();
    expect(booked?.lock_lease_token).toBeNull();
    expect(booked?.lock_expires_at).toBeNull();
    expect(booked?.blackboard_version).toBe(3);
  });
});
