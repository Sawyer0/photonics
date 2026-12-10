import { z } from "zod";
import { CampaignSpecSchema, type CampaignSpec } from "@swarm-voice/contracts";
import type { DbClient } from "../../infra/db/client.js";
import type { CommandInboxRepo } from "../../infra/db/repositories/command-inbox.repo.js";
import type { OutboxRepo } from "../../infra/db/repositories/outbox.repo.js";
import { toUtcIso, type Clock } from "../../infra/clock.js";
import { LockConflictError } from "../../infra/errors.js";

export const VerificationOutcomeSchema = z.enum([
  "CONFIRMED_SPEECH",
  "CONFIRMED_DTMF_1",
  "AMD_MACHINE",
  "NO_ANSWER",
  "VOICEMAIL",
  "DECLINED",
  "TIMEOUT",
]);
export type VerificationOutcome = z.infer<typeof VerificationOutcomeSchema>;

const StoredVoiceLaunchIntentSchema = z.object({
  campaignId: z.string().min(1),
  ownerPhone: z.string().min(1),
  fromNumber: z.string().min(1),
  twimlUrl: z.string().min(1),
  statusCallbackUrl: z.string().min(1),
  spec: CampaignSpecSchema,
});

export interface VoiceLaunchServiceDeps {
  readonly db: DbClient;
  readonly inboxRepo: CommandInboxRepo;
  readonly outboxRepo: OutboxRepo;
  readonly clock: Clock;
  readonly onLaunchConfirmed: (
    spec: CampaignSpec,
  ) => Promise<{ readonly pin?: string } | void>;
}

export interface SubmitVoiceLaunchResult {
  readonly intentId: string;
  readonly verificationEffectId: string;
  readonly status: "PENDING_VERIFICATION";
}

export interface VerificationResult {
  readonly intentId: string;
  readonly launched: boolean;
  readonly reason: VerificationOutcome | "ALREADY_PROCESSED";
  readonly pin?: string;
}

function isLiveConfirmation(outcome: VerificationOutcome): boolean {
  return outcome === "CONFIRMED_SPEECH" || outcome === "CONFIRMED_DTMF_1";
}

/**
 * Persists a policy-checked voice-launch intent until its single owner
 * verification call receives explicit live confirmation (speech or DTMF 1).
 *
 * - Never treats AMD (`AMD_MACHINE`) as confirmation.
 * - Never creates the campaign or fans out target calls before confirmation.
 * - Never retries, leaves voicemail, or fans out on failed confirmation.
 */
export class VoiceLaunchService {
  private readonly deps: VoiceLaunchServiceDeps;

  public constructor(deps: VoiceLaunchServiceDeps) {
    this.deps = deps;
  }

  public async submitVoiceLaunchIntent(params: {
    readonly intentId: string;
    readonly idempotencyKey: string;
    readonly spec: CampaignSpec;
    readonly ownerPhone: string;
    readonly fromNumber: string;
    readonly twimlUrl: string;
    readonly statusCallbackUrl: string;
  }): Promise<SubmitVoiceLaunchResult> {
    const nowIso = toUtcIso(this.deps.clock.nowMs());
    const verificationEffectId = `verify_${params.intentId}`;
    const intentPayload = StoredVoiceLaunchIntentSchema.parse({
      campaignId: params.spec.campaign_id,
      ownerPhone: params.ownerPhone,
      fromNumber: params.fromNumber,
      twimlUrl: params.twimlUrl,
      statusCallbackUrl: params.statusCallbackUrl,
      spec: params.spec,
    });

    await this.deps.db.transaction(async (tx) => {
      const accepted = await this.deps.inboxRepo.acceptCommandTx(tx, {
        commandId: params.intentId,
        campaignId: params.spec.campaign_id,
        commandType: "VOICE_LAUNCH_INTENT",
        idempotencyKey: params.idempotencyKey,
        requestHash: params.idempotencyKey,
        inputJson: JSON.stringify(intentPayload),
        nowIso,
      });
      if (accepted.status === "CONFLICT") {
        throw new LockConflictError(
          `Idempotency conflict for voice launch ${params.intentId}`,
        );
      }
      // The effect id is deterministic and enqueue is insert-if-absent, so a
      // duplicate submission never dials the owner twice.
      await this.deps.outboxRepo.enqueue(tx, {
        effectId: verificationEffectId,
        campaignId: params.spec.campaign_id,
        targetCallId: null,
        commandId: params.intentId,
        effectType: "DIAL_OWNER_VERIFICATION",
        payloadJson: JSON.stringify({
          to: params.ownerPhone,
          from: params.fromNumber,
          twimlUrl: params.twimlUrl,
          statusCallbackUrl: params.statusCallbackUrl,
        }),
        nowIso,
      });
    });

    return {
      intentId: params.intentId,
      verificationEffectId,
      status: "PENDING_VERIFICATION",
    };
  }

  public async handleVerificationOutcome(params: {
    readonly intentId: string;
    readonly outcome: VerificationOutcome;
  }): Promise<VerificationResult> {
    const row = await this.deps.inboxRepo.getCommandById(
      this.deps.db,
      params.intentId,
    );
    if (row === null) {
      throw new Error(`Unknown voice launch intent: ${params.intentId}`);
    }

    if (row.status === "COMPLETED" || row.status === "FAILED") {
      return {
        intentId: params.intentId,
        launched: row.status === "COMPLETED",
        reason: "ALREADY_PROCESSED",
      };
    }

    const parsedIntent = StoredVoiceLaunchIntentSchema.parse(
      JSON.parse(row.input_json),
    );
    const nowIso = toUtcIso(this.deps.clock.nowMs());

    if (isLiveConfirmation(params.outcome)) {
      // Resolve the intent before creating the campaign: both commands share
      // the campaign queue, and an open intent would block the creation drain.
      // The guarded update makes concurrent confirmations single-winner.
      const resolved = await this.deps.db.transaction(async (tx) => {
        const res = await tx.execute(
          `UPDATE campaign_commands
           SET status = 'COMPLETED',
               result_json = $1,
               completed_at = $2,
               updated_at = $2
           WHERE command_id = $3 AND status IN ('PENDING', 'CLAIMED')`,
          [JSON.stringify({ status: "LAUNCHING" }), nowIso, params.intentId],
        );
        return res.rowCount === 1;
      });
      if (!resolved) {
        const latest = await this.deps.inboxRepo.getCommandById(
          this.deps.db,
          params.intentId,
        );
        return {
          intentId: params.intentId,
          launched: latest?.status === "COMPLETED",
          reason: "ALREADY_PROCESSED",
        };
      }
      let confirmation: { readonly pin?: string } | void;
      try {
        confirmation = await this.deps.onLaunchConfirmed(parsedIntent.spec);
      } catch (error: unknown) {
        await this.deps.db.transaction((tx) =>
          tx.execute(
            `UPDATE campaign_commands
             SET status = 'FAILED',
                 error_code = 'LAUNCH_FAILED',
                 error_message = $1,
                 completed_at = $2,
                 updated_at = $2
             WHERE command_id = $3`,
            [
              error instanceof Error ? error.message : "Launch failed",
              nowIso,
              params.intentId,
            ],
          ),
        );
        throw error;
      }
      const pin = confirmation?.pin;
      await this.deps.db.transaction((tx) =>
        tx.execute(
          `UPDATE campaign_commands
           SET result_json = $1, updated_at = $2
           WHERE command_id = $3`,
          [
            JSON.stringify({
              status: "LAUNCHED",
              campaignId: parsedIntent.campaignId,
              outcome: params.outcome,
            }),
            nowIso,
            params.intentId,
          ],
        ),
      );
      return {
        intentId: params.intentId,
        launched: true,
        reason: params.outcome,
        ...(pin !== undefined ? { pin } : {}),
      };
    }

    await this.deps.db.transaction((tx) =>
      tx.execute(
        `UPDATE campaign_commands
         SET status = 'FAILED',
             error_code = 'VERIFICATION_NOT_CONFIRMED',
             error_message = $1,
             completed_at = $2,
             updated_at = $2
         WHERE command_id = $3 AND status IN ('PENDING', 'CLAIMED')`,
        [
          `Voice launch not confirmed: ${params.outcome}`,
          nowIso,
          params.intentId,
        ],
      ),
    );

    return {
      intentId: params.intentId,
      launched: false,
      reason: params.outcome,
    };
  }
}
