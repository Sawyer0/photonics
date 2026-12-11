import { randomUUID } from "node:crypto";
import {
  CampaignSpecSchema,
  type CallCheckpoint,
  type CampaignSpec,
  type CoordinatorEvent,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { toUtcIso } from "../../infra/clock.js";
import { PolicyViolationError } from "../../infra/errors.js";
import type { RouteKind } from "../../infra/db/repositories/routing.repo.js";
import { buildSharedBlackboard } from "./blackboard-builder.js";
import { selectStickyCallerId } from "./caller-id-selection.js";
import { CampaignEventStore } from "./campaign-event-store.js";
import type { DialTargetsParams } from "./target-dialer.js";
import type { SwarmCoordinatorDeps } from "./coordinator-types.js";

const TARGET_ROUTE_KINDS: readonly RouteKind[] = ["voice", "sms"];

type CampaignCreationDeps = Pick<
  SwarmCoordinatorDeps,
  | "db"
  | "clock"
  | "logger"
  | "commandProcessor"
  | "eventBus"
  | "campaignRepo"
  | "checkpointRepo"
  | "timerRepo"
  | "routingRepo"
  | "twilioGateway"
  | "publicBaseUrl"
  | "twilioFromNumber"
  | "twilioNumberPool"
  | "policyGate"
  | "pluginRegistry"
> & {
  readonly campaignExpireSec: number;
  readonly campaignEventStore: CampaignEventStore;
  readonly dialTargets: (params: DialTargetsParams) => Promise<void>;
};

export class CampaignCreation {
  private readonly deps: CampaignCreationDeps;

  public constructor(deps: CampaignCreationDeps) {
    this.deps = deps;
  }

  public async createCampaign(
    spec: CampaignSpec,
    idempotencyKey?: string,
    idempotencyInput?: unknown,
    pinHash?: string,
  ): Promise<SharedBlackboard> {
    const parsedSpec = CampaignSpecSchema.parse(spec);
    const stickyCallerId =
      parsedSpec.twilio_from_number === undefined
        ? selectStickyCallerId(
            this.deps.twilioNumberPool ?? [],
            parsedSpec.campaign_id,
          )
        : undefined;
    const validatedSpec: CampaignSpec =
      stickyCallerId === undefined
        ? parsedSpec
        : CampaignSpecSchema.parse({
            ...parsedSpec,
            twilio_from_number: stickyCallerId,
          });
    return this.deps.commandProcessor.execute(
      {
        campaignId: validatedSpec.campaign_id,
        commandType: "CREATE_CAMPAIGN",
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        input: idempotencyInput ?? validatedSpec,
      },
      async () => {
      const nowMs = this.deps.clock.nowMs();
      const nowIso = toUtcIso(nowMs);
      const expiresAtIso = toUtcIso(nowMs + this.deps.campaignExpireSec * 1000);
      const blackboard = buildSharedBlackboard({
        campaignId: validatedSpec.campaign_id,
        status: "ACTIVE",
        blackboardVersion: 0,
        bestCandidate: null,
        lockState: { status: "UNLOCKED" },
        verifiedUserFacts: validatedSpec.verified_user_facts ?? {},
        activeCallCount: Math.min(
          validatedSpec.targets.length,
          validatedSpec.max_concurrency,
        ),
        updatedAtIso: nowIso,
      });
      const createdEvent: CoordinatorEvent = {
        type: "CAMPAIGN_CREATED",
        campaign_id: validatedSpec.campaign_id,
        spec: validatedSpec,
        expires_at: expiresAtIso,
        occurred_at: nowIso,
      };

      await this.deps.db.transaction(async (tx) => {
        if (this.deps.policyGate !== undefined) {
          await this.deps.policyGate.validateCampaign(tx, validatedSpec);
        }
        await this.deps.campaignRepo.create(tx, {
          campaign_id: validatedSpec.campaign_id,
          status: "ACTIVE",
          blackboard_version: 0,
          spec_json: JSON.stringify(validatedSpec),
          blackboard_json: JSON.stringify(blackboard),
          verified_user_facts_json: JSON.stringify(blackboard.verified_user_facts),
          lock_holder_call_id: null,
          lock_lease_token: null,
          lock_expires_at: null,
          winner_call_id: null,
          confirmation_ref: null,
          ...(pinHash !== undefined ? { user_pin_hash: pinHash } : {}),
          created_at: nowIso,
          updated_at: nowIso,
        });

        const plugin = this.deps.pluginRegistry?.get(validatedSpec.plugin_id);
        for (const target of validatedSpec.targets) {
          const rejection = plugin?.validateTarget?.(target);
          if (rejection !== undefined && rejection !== null) {
            throw new PolicyViolationError(rejection, {
              target_id: target.id,
              campaign_id: validatedSpec.campaign_id,
            });
          }
          const targetCallId = `${validatedSpec.campaign_id}:${target.id}`;
          const checkpoint: CallCheckpoint = {
            target_call_id: targetCallId,
            campaign_id: validatedSpec.campaign_id,
            target_id: target.id,
            target_name: target.name,
            target_phone: target.phone,
            status: "QUEUED",
            counterparty_type: "UNKNOWN",
            attempt_count: 0,
            last_blackboard_version: 0,
            facts: {},
            caveats: [],
            resume_anchor: null,
            callback_at: null,
            updated_at: nowIso,
          };
          await this.deps.checkpointRepo.upsert(tx, {
            target_call_id: targetCallId,
            campaign_id: validatedSpec.campaign_id,
            target_id: target.id,
            target_name: target.name,
            target_phone: target.phone,
            status: "QUEUED",
            attempt_count: 0,
            twilio_call_sid: null,
            conference_name: null,
            counterparty_type: "UNKNOWN",
            checkpoint_json: JSON.stringify(checkpoint),
            created_at: nowIso,
            updated_at: nowIso,
          });
          if (
            this.deps.routingRepo !== undefined &&
            this.deps.twilioFromNumber !== undefined
          ) {
            for (const routeKind of TARGET_ROUTE_KINDS) {
              await this.deps.routingRepo.upsertRoute(tx, {
                twilio_number: this.deps.twilioFromNumber,
                remote_endpoint: target.phone,
                route_kind: routeKind,
                campaign_id: validatedSpec.campaign_id,
                target_call_id: targetCallId,
                expires_at: expiresAtIso,
                created_at: nowIso,
              });
            }
          }
        }

        if (
          this.deps.routingRepo !== undefined &&
          this.deps.twilioFromNumber !== undefined &&
          validatedSpec.hitl_policy.user_phone !== undefined &&
          validatedSpec.targets[0] !== undefined
        ) {
          await this.deps.routingRepo.upsertRoute(tx, {
            twilio_number: this.deps.twilioFromNumber,
            remote_endpoint: validatedSpec.hitl_policy.user_phone,
            route_kind: "sms",
            campaign_id: validatedSpec.campaign_id,
            target_call_id: `${validatedSpec.campaign_id}:${validatedSpec.targets[0].id}`,
            expires_at: expiresAtIso,
            created_at: nowIso,
          });
        }

        await this.deps.campaignEventStore.append(
          tx,
          validatedSpec.campaign_id,
          1,
          createdEvent,
        );
        if (
          validatedSpec.fan_in_mode === "COLLECT_AND_RANK" ||
          validatedSpec.fan_in_mode === "INFO_ONLY"
        ) {
          const barrierSec = validatedSpec.fan_in_barrier_sec ?? 60;
          const barrierFireAtIso = toUtcIso(nowMs + barrierSec * 1000);
          const pendingCallIds = validatedSpec.targets.map(
            (target) => `${validatedSpec.campaign_id}:${target.id}`,
          );
          if (
          this.deps.routingRepo !== undefined &&
          this.deps.twilioFromNumber !== undefined &&
          validatedSpec.hitl_policy.user_phone !== undefined &&
          validatedSpec.targets[0] !== undefined
        ) {
          await this.deps.routingRepo.upsertRoute(tx, {
            twilio_number: this.deps.twilioFromNumber,
            remote_endpoint: validatedSpec.hitl_policy.user_phone,
            route_kind: "sms",
            campaign_id: validatedSpec.campaign_id,
            target_call_id: `${validatedSpec.campaign_id}:${validatedSpec.targets[0].id}`,
            expires_at: expiresAtIso,
            created_at: nowIso,
          });
        }

        await this.deps.campaignEventStore.append(
            tx,
            validatedSpec.campaign_id,
            2,
            {
              type: "FAN_IN_BARRIER_SET",
              campaign_id: validatedSpec.campaign_id,
              expires_at: barrierFireAtIso,
              pending_call_ids: pendingCallIds,
              occurred_at: nowIso,
            },
          );
          await this.deps.timerRepo.schedule(tx, {
            timer_id: randomUUID(),
            campaign_id: validatedSpec.campaign_id,
            target_call_id: null,
            timer_type: "FAN_IN_BARRIER",
            payload_json: JSON.stringify({ campaign_id: validatedSpec.campaign_id }),
            fire_at: barrierFireAtIso,
            status: "PENDING",
            claimed_at: null,
            created_at: nowIso,
          });
        }
        await this.deps.timerRepo.schedule(tx, {
          timer_id: randomUUID(),
          campaign_id: validatedSpec.campaign_id,
          target_call_id: null,
          timer_type: "CAMPAIGN_EXPIRE",
          payload_json: JSON.stringify({ campaign_id: validatedSpec.campaign_id }),
          fire_at: expiresAtIso,
          status: "PENDING",
          claimed_at: null,
          created_at: nowIso,
        });
      });

      this.deps.eventBus.publish(createdEvent);
      this.deps.eventBus.publishBlackboard(blackboard);
      if (
        this.deps.twilioGateway !== undefined &&
        this.deps.publicBaseUrl !== undefined &&
        this.deps.twilioFromNumber !== undefined
      ) {
        const targets = validatedSpec.targets.slice(
          0,
          validatedSpec.max_concurrency,
        );
        await this.deps.dialTargets({
          campaignId: validatedSpec.campaign_id,
          targets,
          twilioGateway: this.deps.twilioGateway,
          publicBaseUrl: this.deps.publicBaseUrl,
          fromNumber: this.deps.twilioFromNumber,
          expiresAtIso,
        });
      }
      this.deps.logger.info(
        { campaign_id: validatedSpec.campaign_id, event: "campaign_created" },
        "campaign_created",
      );
      return blackboard;
    });
  }
}
