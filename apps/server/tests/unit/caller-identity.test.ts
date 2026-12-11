import { describe, expect, it } from "vitest";
import type { DbClient } from "../../src/infra/db/client.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { RoutingRepo } from "../../src/infra/db/repositories/routing.repo.js";
import { UserEndpointRepo } from "../../src/infra/db/repositories/user-endpoint.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import {
  findCallerVoiceRoutes,
  resolveCallerIdentity,
} from "../../src/modules/channel-router/caller-identity.js";

const NOW_ISO = "2026-12-02T12:00:00.000Z";
const EXPIRES_ISO = "2099-12-02T12:00:00.000Z";
const TWILIO_NUMBER = "+15550000001";

async function seedDispatcher(db: DbClient): Promise<void> {
  const endpoints = new UserEndpointRepo();
  await db.transaction(async (tx) => {
    await endpoints.upsert(tx, {
      id: "ue_sip",
      userKey: "dispatcher_1",
      kind: "sip",
      address: "sip:dispatcher@pbx.example.com",
      createdAt: NOW_ISO,
    });
    await endpoints.upsert(tx, {
      id: "ue_phone",
      userKey: "dispatcher_1",
      kind: "phone",
      address: "+15550009999",
      createdAt: NOW_ISO,
    });
  });
}

async function seedRoute(
  db: DbClient,
  params: {
    readonly remoteEndpoint: string;
    readonly role: "USER_HITL" | "COUNTERPARTY";
    readonly targetCallId: string;
  },
): Promise<void> {
  const routing = new RoutingRepo();
  await db.transaction(async (tx) => {
    await tx.execute(
      `INSERT OR IGNORE INTO campaigns
        (campaign_id, status, blackboard_version, spec_json, blackboard_json,
         created_at, updated_at)
       VALUES ('cmp_1', 'ACTIVE', 1, '{}', '{}', $1, $1)`,
      [NOW_ISO],
    );
    await tx.execute(
      `INSERT OR IGNORE INTO call_checkpoints
        (target_call_id, campaign_id, target_id, target_name, target_phone,
         status, checkpoint_json, created_at, updated_at)
       VALUES ($1, 'cmp_1', 't1', 'Shop A', '+15550002221', 'QUEUED', '{}', $2, $2)`,
      [params.targetCallId, NOW_ISO],
    );
    await routing.upsertRoute(tx, {
      twilio_number: TWILIO_NUMBER,
      remote_endpoint: params.remoteEndpoint,
      route_role: params.role,
      route_kind: "voice",
      campaign_id: "cmp_1",
      target_call_id: params.targetCallId,
      expires_at: EXPIRES_ISO,
      created_at: NOW_ISO,
    });
  });
}

describe("caller identity resolution", () => {
  it("expands a SIP caller to every address owned by that dispatcher", async () => {
    const db = new SqliteClient(":memory:");
    await runMigrations(db);
    try {
      await seedDispatcher(db);
      const identity = await resolveCallerIdentity(
        db,
        new UserEndpointRepo(),
        "sip:Dispatcher@PBX.Example.com",
      );
      expect(identity.userKey).toBe("dispatcher_1");
      expect(identity.kind).toBe("sip");
      expect(new Set(identity.addresses)).toEqual(
        new Set(["sip:dispatcher@pbx.example.com", "+15550009999"]),
      );
    } finally {
      await db.close();
    }
  });

  it("finds a route registered on the dispatcher's sibling phone", async () => {
    const db = new SqliteClient(":memory:");
    await runMigrations(db);
    try {
      await seedDispatcher(db);
      await seedRoute(db, {
        remoteEndpoint: "+15550009999",
        role: "USER_HITL",
        targetCallId: "cmp_1:t1",
      });
      const routes = await findCallerVoiceRoutes({
        db,
        routingRepo: new RoutingRepo(),
        userEndpointRepo: new UserEndpointRepo(),
        fromNumber: "sip:dispatcher@pbx.example.com",
        toNumber: TWILIO_NUMBER,
        nowIso: NOW_ISO,
      });
      expect(routes.map((route) => route.target_call_id)).toEqual(["cmp_1:t1"]);
    } finally {
      await db.close();
    }
  });

  it("prefers USER_HITL routes and returns nothing for an unknown SIP caller", async () => {
    const db = new SqliteClient(":memory:");
    await runMigrations(db);
    try {
      await seedDispatcher(db);
      await seedRoute(db, {
        remoteEndpoint: "sip:dispatcher@pbx.example.com",
        role: "COUNTERPARTY",
        targetCallId: "cmp_1:t2",
      });
      await seedRoute(db, {
        remoteEndpoint: "sip:dispatcher@pbx.example.com",
        role: "USER_HITL",
        targetCallId: "cmp_1:t1",
      });
      const routes = await findCallerVoiceRoutes({
        db,
        routingRepo: new RoutingRepo(),
        userEndpointRepo: new UserEndpointRepo(),
        fromNumber: "sip:dispatcher@pbx.example.com",
        toNumber: TWILIO_NUMBER,
        nowIso: NOW_ISO,
      });
      expect(routes.map((route) => route.route_role)).toEqual([
        "USER_HITL",
        "COUNTERPARTY",
      ]);

      const unknown = await findCallerVoiceRoutes({
        db,
        routingRepo: new RoutingRepo(),
        userEndpointRepo: new UserEndpointRepo(),
        fromNumber: "sip:stranger@pbx.example.com",
        toNumber: TWILIO_NUMBER,
        nowIso: NOW_ISO,
      });
      expect(unknown).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
