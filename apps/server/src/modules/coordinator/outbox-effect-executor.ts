import type { DbClient } from "../../infra/db/client.js";
import type { EffectOutboxRow, OutboxRepo } from "../../infra/db/repositories/outbox.repo.js";
import { toUtcIso, type Clock } from "../../infra/clock.js";
import type { TwilioGateway } from "../../infra/twilio/twilio-gateway.js";
import {
  BridgeUserTakeoverPayloadSchema,
  DialConferenceTargetPayloadSchema,
  DialOwnerPayloadSchema,
  DialUserHitlPayloadSchema,
  type VoiceEffectType,
} from "./outbox-schemas.js";

export interface OutboxEffectExecutorDeps {
  readonly db: DbClient;
  readonly outboxRepo: OutboxRepo;
  readonly clock: Clock;
  readonly twilioGateway: TwilioGateway;
}

/**
 * Performs the Twilio side effect for one claimed outbox row.
 *
 * `DIAL_CONFERENCE_TARGET` persists the dialed call SID before attaching the
 * AI participant, so a retry after a partial failure never redials the target.
 */
export class OutboxEffectExecutor {
  private readonly deps: OutboxEffectExecutorDeps;

  public constructor(deps: OutboxEffectExecutorDeps) {
    this.deps = deps;
  }

  public async execute(
    effectType: VoiceEffectType,
    row: EffectOutboxRow,
    claimToken: string,
  ): Promise<string | null> {
    const raw: unknown = JSON.parse(row.payload_json);
    switch (effectType) {
      case "DIAL_CONFERENCE_TARGET":
        return this.dialConferenceTarget(row, claimToken, raw);
      case "DIAL_USER_HITL": {
        const p = DialUserHitlPayloadSchema.parse(raw);
        const res = await this.deps.twilioGateway.dialUserHitl({
          to: p.to,
          from: p.from,
          twimlUrl: p.twimlUrl,
          statusCallbackUrl: p.statusCallbackUrl,
          timeoutSeconds: p.timeoutSeconds,
        });
        return res.callSid;
      }
      case "DIAL_TERMINAL_OWNER":
      case "DIAL_OWNER_VERIFICATION": {
        const p = DialOwnerPayloadSchema.parse(raw);
        const res = await this.deps.twilioGateway.dialUserHitl({
          to: p.to,
          from: p.from,
          twimlUrl: p.twimlUrl,
          statusCallbackUrl: p.statusCallbackUrl,
          timeoutSeconds: 30,
        });
        return res.callSid;
      }
      case "BRIDGE_USER_TAKEOVER": {
        const p = BridgeUserTakeoverPayloadSchema.parse(raw);
        const res = await this.deps.twilioGateway.bridgeUserTakeover({
          conferenceName: p.conferenceName,
          userEndpoint: p.to,
          from: p.from,
          statusCallbackUrl: p.statusCallbackUrl,
        });
        return res.callSid;
      }
    }
  }

  private async dialConferenceTarget(
    row: EffectOutboxRow,
    claimToken: string,
    raw: unknown,
  ): Promise<string> {
    const p = DialConferenceTargetPayloadSchema.parse(raw);
    let callSid = row.provider_ref;
    if (callSid === null) {
      const res = await this.deps.twilioGateway.dialConferenceTarget({
        to: p.to,
        from: p.from,
        conferenceName: p.conferenceName,
        statusCallbackUrl: p.statusCallbackUrl,
        twimlUrl: p.twimlUrl,
        ...(p.machineDetection !== undefined
          ? { machineDetection: p.machineDetection }
          : {}),
        ...(p.asyncAmd !== undefined ? { asyncAmd: p.asyncAmd } : {}),
        ...(p.asyncAmdStatusCallback !== undefined
          ? { asyncAmdStatusCallback: p.asyncAmdStatusCallback }
          : {}),
      });
      callSid = res.callSid;
      // Persist the dial before attaching so a retry never redials.
      await this.deps.db.transaction((tx) =>
        this.deps.outboxRepo.recordProviderRef(tx, {
          effectId: row.effect_id,
          claimToken,
          providerRef: res.callSid,
          nowIso: toUtcIso(this.deps.clock.nowMs()),
        }),
      );
    }
    await this.deps.twilioGateway.attachAiParticipant({
      conferenceName: p.conferenceName,
      from: p.from,
      twimlUrl: p.aiTwimlUrl,
      statusCallbackUrl: p.statusCallbackUrl,
    });
    return callSid;
  }
}
