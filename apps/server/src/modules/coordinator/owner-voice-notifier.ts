import { CampaignSpecSchema, type CampaignStatus } from "@swarm-voice/contracts";
import { toUtcIso, type Clock } from "../../infra/clock.js";
import type { DbClient } from "../../infra/db/client.js";
import type { OutboxRepo } from "../../infra/db/repositories/outbox.repo.js";

export interface TerminalOwnerCallRequest {
  readonly campaignId: string;
  readonly status: CampaignStatus;
  readonly reason: string;
}

export interface OwnerVoiceNotificationResult {
  readonly enqueued: boolean;
  readonly reason:
    | "ENQUEUED"
    | "NO_OWNER_PHONE"
    | "NO_FROM_NUMBER"
    | "ALREADY_ENQUEUED"
    | "UNKNOWN_CAMPAIGN";
}

export interface OwnerVoiceNotifierDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly outboxRepo: OutboxRepo;
  readonly publicBaseUrl: string;
  readonly twilioFromNumber: string | undefined;
}

/**
 * Enqueues the single concise owner voice call for a terminal campaign result.
 *
 * - One effect per campaign (`terminal_owner_<campaignId>`), so replays and
 *   duplicate terminal events never redial.
 * - No effect when the campaign has no owner phone or no from number.
 * - Never enqueues SMS; detailed progress stays in the Control Room.
 */
export class OwnerVoiceNotifier {
  private readonly deps: OwnerVoiceNotifierDeps;

  public constructor(deps: OwnerVoiceNotifierDeps) {
    this.deps = deps;
  }

  public async notifyTerminal(
    request: TerminalOwnerCallRequest,
  ): Promise<OwnerVoiceNotificationResult> {
    const fromNumber = this.deps.twilioFromNumber;
    if (fromNumber === undefined) {
      return { enqueued: false, reason: "NO_FROM_NUMBER" };
    }
    return this.deps.db.transaction(async (tx) => {
      const rows = await tx.query<{ spec_json: string }>(
        "SELECT spec_json FROM campaigns WHERE campaign_id = $1",
        [request.campaignId],
      );
      const row = rows[0];
      if (row === undefined) {
        return { enqueued: false, reason: "UNKNOWN_CAMPAIGN" };
      }
      const spec = CampaignSpecSchema.parse(JSON.parse(row.spec_json));
      const ownerPhone = spec.hitl_policy.user_phone;
      if (ownerPhone === undefined) {
        return { enqueued: false, reason: "NO_OWNER_PHONE" };
      }
      const effectId = `terminal_owner_${request.campaignId}`;
      const existing = await tx.query<{ effect_id: string }>(
        "SELECT effect_id FROM effect_outbox WHERE effect_id = $1",
        [effectId],
      );
      if (existing.length > 0) {
        return { enqueued: false, reason: "ALREADY_ENQUEUED" };
      }
      await this.deps.outboxRepo.enqueue(tx, {
        effectId,
        campaignId: request.campaignId,
        targetCallId: null,
        commandId: null,
        effectType: "DIAL_TERMINAL_OWNER",
        payloadJson: JSON.stringify({
          to: ownerPhone,
          from: fromNumber,
          twimlUrl:
            `${this.deps.publicBaseUrl}/twiml/terminal/` +
            encodeURIComponent(request.campaignId),
          statusCallbackUrl: `${this.deps.publicBaseUrl}/v1/webhooks/twilio/status`,
        }),
        nowIso: toUtcIso(this.deps.clock.nowMs()),
      });
      return { enqueued: true, reason: "ENQUEUED" };
    });
  }
}
