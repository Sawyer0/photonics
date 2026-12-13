import { randomUUID } from "node:crypto";
import { normalizeEndpointAddress } from "@swarm-voice/contracts";
import type { CampaignSpec, TargetSpec } from "@swarm-voice/contracts";
import type { Clock } from "../../infra/clock.js";
import type { DbClient } from "../../infra/db/client.js";
import {
  OWNER_USER_KEY,
  type UserEndpointRepo,
} from "../../infra/db/repositories/user-endpoint.repo.js";
import type {
  VoiceLaunchRequestView,
  VoiceLaunchResultView,
} from "../call-actor/inbound-triage-port.js";
import {
  mapBrowserLinePhrase,
  normalizeSpokenPhone,
} from "../channel-router/voice-launch-targets.js";
import type { GoalCompilerService } from "../goal-compiler/goal-compiler.service.js";
import type { PolicyGateService } from "../policy-gate/policy-gate.service.js";
import type { VoiceLaunchService } from "../coordinator/voice-launch.js";

export interface InboundVoiceLaunchDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly callerNumber: string;
  readonly twilioNumber: string;
  readonly userEndpointRepo: UserEndpointRepo;
  readonly goalCompiler?: GoalCompilerService;
  readonly policyGate?: PolicyGateService;
  readonly voiceLaunch?: VoiceLaunchService;
  readonly publicBaseUrl?: string;
  readonly defaultPluginId?: string;
}

/** Compiles, policy-checks, and submits a voice launch from a triage call. */
export async function launchVoiceCampaign(
  deps: InboundVoiceLaunchDeps,
  request: VoiceLaunchRequestView,
): Promise<VoiceLaunchResultView> {
  const { voiceLaunch, goalCompiler, policyGate, publicBaseUrl } = deps;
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
  const callerEndpoint = normalizeEndpointAddress(deps.callerNumber);
  if (callerEndpoint !== null) {
    await deps.db.transaction((tx) =>
      deps.userEndpointRepo.upsert(tx, {
        id: `ue_owner_${callerEndpoint.address}`,
        userKey: OWNER_USER_KEY,
        kind: callerEndpoint.kind,
        address: callerEndpoint.address,
        createdAt: deps.clock.now().toISOString(),
      }),
    );
  }
  let spec: CampaignSpec;
  try {
    spec = await goalCompiler.compile({
      campaign_id: campaignId,
      plugin_id: deps.defaultPluginId ?? "quote-swarm",
      raw_goal: request.goal,
      targets,
    });
    await deps.db.transaction(async (tx) => {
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
    ownerPhone: deps.callerNumber,
    fromNumber: deps.twilioNumber,
    twimlUrl: `${publicBaseUrl}/twiml/voice-launch/${intentId}`,
    statusCallbackUrl:
      `${publicBaseUrl}/v1/webhooks/twilio/voice-launch-status/${intentId}`,
  });
  return { accepted: true, reason: "PENDING_VERIFICATION" };
}
