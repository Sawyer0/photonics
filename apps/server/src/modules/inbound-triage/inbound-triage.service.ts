import { randomUUID } from "node:crypto";
import { FreightMilestoneSchema, normalizeEndpointAddress } from "@swarm-voice/contracts";
import type { CampaignSpec, TargetSpec } from "@swarm-voice/contracts";
import type { Clock } from "../../infra/clock.js";
import type { DbClient } from "../../infra/db/client.js";
import type { CampaignRepo } from "../../infra/db/repositories/campaign.repo.js";
import type { DriverRepo } from "../../infra/db/repositories/driver.repo.js";
import type { HitlRepo } from "../../infra/db/repositories/hitl.repo.js";
import type { RoutingRepo } from "../../infra/db/repositories/routing.repo.js";
import {
  OWNER_USER_KEY,
  type UserEndpointRepo,
} from "../../infra/db/repositories/user-endpoint.repo.js";
import { campaignPinDigest } from "../../infra/security/campaign-pin.js";
import type { HitlEscalatorService } from "../hitl-escalator/hitl-escalator.service.js";
import type { SwarmCoordinator } from "../coordinator/swarm-coordinator.js";
import type {
  AuthorizedSwarmStatusView,
  CallbackRecoveryView,
  CallerDriverProfileView,
  HitlResolutionView,
  InboundTriagePort,
  PinVerificationView,
  VoiceLaunchRequestView,
  VoiceLaunchResultView,
} from "../call-actor/inbound-triage-port.js";
import type { CallbackRecovery } from "../channel-router/callback-recovery.js";
import { resolveDriverIdentity } from "../channel-router/driver-identity.js";
import {
  mapBrowserLinePhrase,
  normalizeSpokenPhone,
} from "../channel-router/voice-launch-targets.js";
import type { GoalCompilerService } from "../goal-compiler/goal-compiler.service.js";
import type { PolicyGateService } from "../policy-gate/policy-gate.service.js";
import type { VoiceLaunchService } from "../coordinator/voice-launch.js";

export interface InboundTriageServiceDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly callerNumber: string;
  readonly twilioNumber: string;
  readonly routingRepo: RoutingRepo;
  readonly userEndpointRepo: UserEndpointRepo;
  readonly driverRepo?: DriverRepo;
  readonly campaignRepo: CampaignRepo;
  readonly hitlRepo: HitlRepo;
  readonly callbackRecovery: CallbackRecovery;
  readonly coordinator: SwarmCoordinator;
  readonly hitlEscalator: HitlEscalatorService;
  readonly goalCompiler?: GoalCompilerService;
  readonly policyGate?: PolicyGateService;
  readonly voiceLaunch?: VoiceLaunchService;
  readonly publicBaseUrl?: string;
  readonly defaultPluginId?: string;
}

/**
 * Server-side adapter for triage actors. It owns route lookup, PIN state, and
 * coordinator calls so `modules/call-actor/` never imports database code.
 */
export class InboundTriageService implements InboundTriagePort {
  private readonly deps: InboundTriageServiceDeps;
  private verifiedCampaignId: string | null = null;

  public constructor(deps: InboundTriageServiceDeps) {
    this.deps = deps;
  }

  public async resolveCallerProfile(): Promise<CallerDriverProfileView> {
    const driverRepo = this.deps.driverRepo;
    if (driverRepo === undefined) {
      return {
        kind: "UNKNOWN",
        displayName: "New driver",
        carrier: null,
        loadId: null,
        lane: null,
      };
    }
    const identity = await this.deps.db.transaction((tx) =>
      resolveDriverIdentity(tx, driverRepo, this.deps.callerNumber),
    );
    return {
      kind: identity.kind,
      displayName: identity.profile.displayName,
      carrier: identity.profile.carrier,
      loadId: identity.profile.loadId,
      lane: identity.profile.lane,
    };
  }

  public async recoverCallback(hints: {
    readonly contactName?: string;
    readonly referenceId?: string;
    readonly topic?: string;
  }): Promise<CallbackRecoveryView> {
    const result = await this.deps.callbackRecovery.recover({
      twilioNumber: this.deps.twilioNumber,
      callerNumber: this.deps.callerNumber,
      hints,
    });
    const candidates = result.candidates.map((candidate) => ({
      campaignId: candidate.campaignId,
      targetCallId: candidate.targetCallId,
      targetName: candidate.targetName,
      status: candidate.status,
      goal: candidate.goal,
    }));
    if (result.kind === "UNIQUE" || result.kind === "CLOSED") {
      const spec = await this.deps.coordinator.getCampaignSpec(
        result.candidates[0]?.campaignId ?? "",
      );
      const milestoneTarget =
        spec.targets.find(
          (target) => target.id === result.checkpoint?.target_id,
        ) ?? spec.targets[0];
      const milestone = FreightMilestoneSchema.safeParse(
        milestoneTarget?.metadata?.["milestone"],
      );
      return {
        kind: result.kind,
        candidates,
        checkpoint: result.checkpoint,
        blackboard: result.blackboard,
        goal: spec.goal,
        hardConstraints: spec.hard_constraints.map(
          (constraint) =>
            `${constraint.field} ${constraint.operator} ${String(constraint.value)}`,
        ),
        pluginId: spec.plugin_id,
        sttHints: spec.stt_hints ?? [],
        ...(milestone.success ? { milestone: milestone.data } : {}),
      };
    }
    return { kind: result.kind, candidates };
  }

  public async verifyCampaignPin(pin: string): Promise<PinVerificationView> {
    const nowIso = this.deps.clock.now().toISOString();
    const campaignIds = await this.deps.db.transaction(async (tx) => {
      const routes = await this.deps.routingRepo.findActiveRoutes(
        tx,
        this.deps.twilioNumber,
        this.deps.callerNumber,
        "voice",
        nowIso,
      );
      return [...new Set(routes.map((route) => route.campaign_id))];
    });
    let verifiedCampaignId: string | null = null;
    let locked = false;
    for (const campaignId of campaignIds) {
      const result = await this.deps.coordinator.verifyCampaignPin(
        campaignId,
        campaignPinDigest(campaignId, pin),
      );
      if (result.verified) {
        verifiedCampaignId = campaignId;
      }
      locked = locked || result.locked;
    }
    if (verifiedCampaignId !== null) {
      this.verifiedCampaignId = verifiedCampaignId;
      return { verified: true, locked: false };
    }
    return { verified: false, locked };
  }

  public async getAuthorizedSwarmStatus(): Promise<AuthorizedSwarmStatusView | null> {
    const campaignId = this.verifiedCampaignId;
    if (campaignId === null) {
      return null;
    }
    const blackboard = await this.deps.coordinator.getBlackboard(campaignId);
    const replayed = await this.deps.coordinator.replayCampaign(campaignId);
    const campaignRow = await this.deps.db.transaction((tx) =>
      this.deps.campaignRepo.findById(tx, campaignId),
    );
    const openHitl = await this.deps.hitlRepo.listOpenByCampaign(
      this.deps.db,
      campaignId,
    );
    return {
      campaignId,
      status: blackboard.status,
      bestCandidateName: blackboard.best_candidate?.target_name ?? null,
      winnerCallId: replayed.winner_call_id,
      confirmationRef: campaignRow?.confirmation_ref ?? null,
      openHitlCount: openHitl.length,
    };
  }

  public async resolveHitlVoice(
    facts: Readonly<Record<string, string | number | boolean>>,
    _summary: string,
  ): Promise<HitlResolutionView> {
    const campaignId = this.verifiedCampaignId;
    if (campaignId === null) {
      return { resolved: false, reason: "Campaign PIN required" };
    }
    const open = await this.deps.hitlRepo.listOpenByCampaign(
      this.deps.db,
      campaignId,
    );
    if (open.length === 0) {
      return { resolved: false, reason: "No open question" };
    }
    await this.deps.coordinator.applyVerifiedUserFacts(campaignId, facts);
    await this.deps.hitlEscalator.handleUserAnswered(campaignId, facts);
    return { resolved: true, reason: "ANSWERED" };
  }

  public async startVoiceLaunch(
    request: VoiceLaunchRequestView,
  ): Promise<VoiceLaunchResultView> {
    const { voiceLaunch, goalCompiler, policyGate, publicBaseUrl } = this.deps;
    if (
      voiceLaunch === undefined ||
      goalCompiler === undefined ||
      policyGate === undefined ||
      publicBaseUrl === undefined
    ) {
      return {
        accepted: false,
        reason: "Voice launch is not configured on this deployment",
      };
    }
    const targets: TargetSpec[] = [];
    const needsCountryCode: string[] = [];
    for (let index = 0; index < request.targets.length; index += 1) {
      const spoken = request.targets[index] ?? "";
      const browserLine = mapBrowserLinePhrase(spoken);
      if (browserLine !== null) {
        targets.push({
          id: `voice_${index + 1}`,
          name: browserLine,
          phone: browserLine,
        });
        continue;
      }
      const phone = normalizeSpokenPhone(spoken);
      if (phone.kind === "E164") {
        targets.push({
          id: `voice_${index + 1}`,
          name: phone.e164,
          phone: phone.e164,
        });
      } else if (phone.kind === "NEEDS_COUNTRY_CODE") {
        needsCountryCode.push(spoken);
      }
    }
    if (needsCountryCode.length > 0) {
      return {
        accepted: false,
        reason: `Ask for the country code for: ${needsCountryCode.join(", ")}`,
      };
    }
    if (targets.length === 0) {
      return { accepted: false, reason: "No valid targets were provided" };
    }
    const campaignId = `cmp_${randomUUID()}`;
    const callerEndpoint = normalizeEndpointAddress(this.deps.callerNumber);
    if (callerEndpoint !== null) {
      await this.deps.db.transaction((tx) =>
        this.deps.userEndpointRepo.upsert(tx, {
          id: `ue_owner_${callerEndpoint.address}`,
          userKey: OWNER_USER_KEY,
          kind: callerEndpoint.kind,
          address: callerEndpoint.address,
          createdAt: this.deps.clock.now().toISOString(),
        }),
      );
    }
    let spec: CampaignSpec;
    try {
      spec = await goalCompiler.compile({
        campaign_id: campaignId,
        plugin_id: this.deps.defaultPluginId ?? "quote-swarm",
        raw_goal: request.goal,
        targets,
      });
      await this.deps.db.transaction(async (tx) => {
        await policyGate.validateCampaign(tx, spec);
      });
    } catch (err: unknown) {
      return {
        accepted: false,
        reason: err instanceof Error ? err.message : "Policy rejected the request",
      };
    }
    const intentId = `vli_${randomUUID()}`;
    await voiceLaunch.submitVoiceLaunchIntent({
      intentId,
      idempotencyKey: `voice-launch:${intentId}`,
      spec,
      ownerPhone: this.deps.callerNumber,
      fromNumber: this.deps.twilioNumber,
      twimlUrl: `${publicBaseUrl}/twiml/voice-launch/${intentId}`,
      statusCallbackUrl:
        `${publicBaseUrl}/v1/webhooks/twilio/voice-launch-status/${intentId}`,
    });
    return { accepted: true, reason: "PENDING_VERIFICATION" };
  }
}
