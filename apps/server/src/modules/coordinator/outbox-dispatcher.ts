import { z } from "zod";
import type { DbClient } from "../../infra/db/client.js";
import type {
  EffectOutboxRow,
  OutboxRepo,
} from "../../infra/db/repositories/outbox.repo.js";
import { toUtcIso, type Clock } from "../../infra/clock.js";
import type { TwilioGateway } from "../../infra/twilio/twilio-gateway.js";

export const VoiceEffectTypeSchema = z.enum([
  "DIAL_CONFERENCE_TARGET",
  "DIAL_TERMINAL_OWNER",
  "DIAL_USER_HITL",
  "BRIDGE_USER_TAKEOVER",
  "DIAL_OWNER_VERIFICATION",
]);
export type VoiceEffectType = z.infer<typeof VoiceEffectTypeSchema>;

const ONE_ATTEMPT_EFFECTS: ReadonlySet<VoiceEffectType> = new Set([
  "DIAL_OWNER_VERIFICATION",
  "DIAL_USER_HITL",
]);

export const DialConferenceTargetPayloadSchema = z.object({
  to: z.string().min(1),
  from: z.string().min(1),
  conferenceName: z.string().min(1),
  statusCallbackUrl: z.string().min(1),
  twimlUrl: z.string().min(1),
  aiTwimlUrl: z.string().min(1),
});

export const DialUserHitlPayloadSchema = z.object({
  to: z.string().min(1),
  from: z.string().min(1),
  twimlUrl: z.string().min(1),
  statusCallbackUrl: z.string().min(1),
  timeoutSeconds: z.number().int().positive(),
});

export const DialOwnerPayloadSchema = z.object({
  to: z.string().min(1),
  from: z.string().min(1),
  twimlUrl: z.string().min(1),
  statusCallbackUrl: z.string().min(1),
});

export const BridgeUserTakeoverPayloadSchema = z.object({
  conferenceName: z.string().min(1),
  to: z.string().min(1),
  from: z.string().min(1),
  statusCallbackUrl: z.string().min(1),
});

export interface ReconcileResult {
  readonly status: "DISPATCHED" | "FAILED" | "UNCERTAIN";
  readonly providerRef: string | null;
  readonly errorMessage: string | null;
}

export interface OutboxDispatcherDeps {
  readonly db: DbClient;
  readonly outboxRepo: OutboxRepo;
  readonly clock: Clock;
  readonly twilioGateway: TwilioGateway;
  readonly claimLeaseMs?: number;
  readonly maxAttempts?: number;
  readonly generateToken: () => string;
  readonly reconcileProviderOutcome?: (
    row: EffectOutboxRow,
  ) => Promise<ReconcileResult>;
  readonly onUnresolvedEffect?: (row: EffectOutboxRow) => void;
}

export interface DispatchSummary {
  readonly claimed: number;
  readonly dispatched: number;
  readonly unresolved: number;
  readonly failed: number;
}

/**
 * Dispatches persisted voice-call outbox effects after DB commit.
 *
 * At-least-once & one-attempt contract:
 * - Effects are committed in `effect_outbox` alongside their scheduling state.
 * - `DIAL_OWNER_VERIFICATION` and `DIAL_USER_HITL` are strictly one-attempt:
 *   if a claim expires after a crash or lost response (`attempt_count > 1`),
 *   they are reconciled via provider state/callbacks or marked `UNRESOLVED`
 *   rather than blindly redialed.
 * - Outbound SMS effects are never enqueued or dispatched.
 */
export class OutboxDispatcher {
  private readonly deps: OutboxDispatcherDeps;
  private readonly claimLeaseMs: number;
  private readonly maxAttempts: number;

  public constructor(deps: OutboxDispatcherDeps) {
    this.deps = deps;
    this.claimLeaseMs = deps.claimLeaseMs ?? 30_000;
    this.maxAttempts = deps.maxAttempts ?? 3;
  }

  public async dispatchPending(limit = 20): Promise<DispatchSummary> {
    const nowMs = this.deps.clock.nowMs();
    const nowIso = toUtcIso(nowMs);
    const claimExpiresAt = toUtcIso(nowMs + this.claimLeaseMs);
    const claimToken = this.deps.generateToken();

    const claimed = await this.deps.outboxRepo.claimPending(this.deps.db, {
      claimToken,
      nowIso,
      claimExpiresAt,
      limit,
    });

    let dispatched = 0;
    let unresolved = 0;
    let failed = 0;

    for (const row of claimed) {
      const outcome = await this.processClaimedRow(row, claimToken);
      if (outcome === "DISPATCHED") {
        dispatched += 1;
      } else if (outcome === "UNRESOLVED") {
        unresolved += 1;
      } else {
        failed += 1;
      }
    }

    return {
      claimed: claimed.length,
      dispatched,
      unresolved,
      failed,
    };
  }

  public async reconcileCallback(params: {
    readonly effectId: string;
    readonly providerRef: string | null;
    readonly status: "DISPATCHED" | "FAILED";
    readonly errorMessage: string | null;
  }): Promise<boolean> {
    const nowIso = toUtcIso(this.deps.clock.nowMs());
    return this.deps.db.transaction((tx) =>
      this.deps.outboxRepo.reconcileOutcome(tx, {
        effectId: params.effectId,
        providerRef: params.providerRef,
        status: params.status,
        errorMessage: params.errorMessage,
        nowIso,
      }),
    );
  }

  private async processClaimedRow(
    row: EffectOutboxRow,
    claimToken: string,
  ): Promise<"DISPATCHED" | "UNRESOLVED" | "FAILED"> {
    const parsedType = VoiceEffectTypeSchema.safeParse(row.effect_type);
    if (!parsedType.success) {
      const nowIso = toUtcIso(this.deps.clock.nowMs());
      await this.deps.db.transaction((tx) =>
        this.deps.outboxRepo.markFailedOrUnresolved(tx, {
          effectId: row.effect_id,
          claimToken,
          status: "FAILED",
          errorMessage: `Unsupported effect_type: ${row.effect_type}`,
          nowIso,
        }),
      );
      return "FAILED";
    }

    const effectType = parsedType.data;
    const isOneAttempt = ONE_ATTEMPT_EFFECTS.has(effectType);

    if (row.attempt_count > 1 && isOneAttempt) {
      return this.reconcileUncertainEffect(row, claimToken);
    }

    if (row.attempt_count > this.maxAttempts) {
      return this.markUnresolved(
        row,
        claimToken,
        `Exceeded maxAttempts (${this.maxAttempts})`,
      );
    }

    try {
      const providerRef = await this.executeTwilioEffect(
        effectType,
        row.payload_json,
      );
      const nowIso = toUtcIso(this.deps.clock.nowMs());
      await this.deps.db.transaction((tx) =>
        this.deps.outboxRepo.markDispatched(tx, {
          effectId: row.effect_id,
          claimToken,
          providerRef,
          nowIso,
        }),
      );
      return "DISPATCHED";
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Unknown dispatch error";
      if (isOneAttempt || row.attempt_count >= this.maxAttempts) {
        return this.markUnresolved(row, claimToken, message);
      }
      return "FAILED";
    }
  }

  private async reconcileUncertainEffect(
    row: EffectOutboxRow,
    claimToken: string,
  ): Promise<"DISPATCHED" | "UNRESOLVED" | "FAILED"> {
    if (this.deps.reconcileProviderOutcome !== undefined) {
      const result = await this.deps.reconcileProviderOutcome(row);
      const nowIso = toUtcIso(this.deps.clock.nowMs());
      if (result.status === "DISPATCHED") {
        await this.deps.db.transaction((tx) =>
          this.deps.outboxRepo.markDispatched(tx, {
            effectId: row.effect_id,
            claimToken,
            providerRef: result.providerRef,
            nowIso,
          }),
        );
        return "DISPATCHED";
      }
      if (result.status === "FAILED") {
        await this.deps.db.transaction((tx) =>
          this.deps.outboxRepo.markFailedOrUnresolved(tx, {
            effectId: row.effect_id,
            claimToken,
            status: "FAILED",
            errorMessage: result.errorMessage ?? "Reconciled as failed",
            nowIso,
          }),
        );
        return "FAILED";
      }
    }

    return this.markUnresolved(
      row,
      claimToken,
      "Uncertain provider outcome on re-claim; refusing blind redelivery",
    );
  }

  private async markUnresolved(
    row: EffectOutboxRow,
    claimToken: string,
    errorMessage: string,
  ): Promise<"UNRESOLVED"> {
    const nowIso = toUtcIso(this.deps.clock.nowMs());
    const updated = await this.deps.db.transaction((tx) =>
      this.deps.outboxRepo.markFailedOrUnresolved(tx, {
        effectId: row.effect_id,
        claimToken,
        status: "UNRESOLVED",
        errorMessage,
        nowIso,
      }),
    );
    if (updated && this.deps.onUnresolvedEffect !== undefined) {
      this.deps.onUnresolvedEffect(row);
    }
    return "UNRESOLVED";
  }

  private async executeTwilioEffect(
    effectType: VoiceEffectType,
    payloadJson: string,
  ): Promise<string | null> {
    const raw: unknown = JSON.parse(payloadJson);
    switch (effectType) {
      case "DIAL_CONFERENCE_TARGET": {
        const p = DialConferenceTargetPayloadSchema.parse(raw);
        const res = await this.deps.twilioGateway.dialConferenceTarget({
          to: p.to,
          from: p.from,
          conferenceName: p.conferenceName,
          statusCallbackUrl: p.statusCallbackUrl,
          twimlUrl: p.twimlUrl,
        });
        await this.deps.twilioGateway.attachAiParticipant({
          conferenceName: p.conferenceName,
          from: p.from,
          twimlUrl: p.aiTwimlUrl,
          statusCallbackUrl: p.statusCallbackUrl,
        });
        return res.callSid;
      }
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
          userPhone: p.to,
          from: p.from,
          statusCallbackUrl: p.statusCallbackUrl,
        });
        return res.callSid;
      }
    }
  }
}
