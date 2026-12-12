import type { CoordinatorEvent, SharedBlackboard } from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import type { IdempotencyRepo } from '../../infra/db/repositories/idempotency.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { CallSnapshot, TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import {
  buildHandoffAttemptedEvent,
  buildHandoffResolvedEvent,
  type DispatcherOutcome,
} from './handoff-events.js';
import { buildHandoffPayload, type HandoffMode } from './handoff-payload.js';
import { buildStudioHandoffRedirect } from './studio-handoff-twiml.js';

export interface HandoffCoordinatorPort {
  emitEvent(event: CoordinatorEvent): Promise<void>;
  endCall?(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly outcome: 'UNREACHABLE';
    readonly summary: string;
  }): Promise<void>;
}

export interface DispatcherHandoffDeps {
  readonly clock: Clock;
  readonly db: DbClient;
  readonly idempotencyRepo: IdempotencyRepo;
  readonly twilio: TwilioGateway;
  readonly coordinator: HandoffCoordinatorPort;
  readonly logger: Logger;
  readonly mode: HandoffMode;
  readonly accountSid?: string;
  readonly studioFlowSid?: string;
  readonly tacVoiceDomain?: string;
}

export interface HandoffRequest {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly businessCallSid: string;
  readonly blackboard: SharedBlackboard;
  readonly escalationReason: string;
  readonly loadId?: string;
  readonly milestone?: string;
  readonly summary?: string;
  readonly dispatcherEndpoint?: string;
}

export type HandoffAttemptResult =
  | { readonly attempted: true; readonly handoffId: string }
  | {
      readonly attempted: false;
      readonly reason:
        | 'NOT_CONFIGURED'
        | 'NO_LIVE_CALL'
        | 'ALREADY_ATTEMPTED'
        | 'REDIRECT_FAILED';
      readonly handoffId?: string;
    };

export interface HandoffOutcomeRequest {
  readonly handoffId: string;
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly dispatcherOutcome: DispatcherOutcome;
}

/** A call in one of these states cannot have accepted a new redirect. */
const TERMINAL_CALL_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'canceled',
  'failed',
  'busy',
  'no-answer',
]);

/**
 * Owns the dispatcher handoff attempt: one idempotent redirect of the live
 * business call into the Studio Flow, followed by an outcome callback.
 */
export class DispatcherHandoff {
  private readonly deps: DispatcherHandoffDeps;

  public constructor(deps: DispatcherHandoffDeps) {
    this.deps = deps;
  }

  public async attempt(request: HandoffRequest): Promise<HandoffAttemptResult> {
    const { accountSid, studioFlowSid } = this.deps;
    if (accountSid === undefined || studioFlowSid === undefined) {
      return { attempted: false, reason: 'NOT_CONFIGURED' };
    }
    if (request.businessCallSid.length === 0) {
      return { attempted: false, reason: 'NO_LIVE_CALL' };
    }

    const payload = buildHandoffPayload({
      campaignId: request.campaignId,
      targetCallId: request.targetCallId,
      escalationReason: request.escalationReason,
      blackboard: request.blackboard,
      mode: this.deps.mode,
      ...(request.loadId !== undefined ? { loadId: request.loadId } : {}),
      ...(request.milestone !== undefined ? { milestone: request.milestone } : {}),
      ...(request.summary !== undefined ? { summary: request.summary } : {}),
    });
    const nowIso = this.deps.clock.now().toISOString();
    const claimKey = `dispatcher_handoff:${payload.handoffId}`;
    const claimed = await this.deps.db.transaction((tx) =>
      this.deps.idempotencyRepo.tryClaim(
        tx,
        claimKey,
        'dispatcher_handoff',
        nowIso,
      ),
    );
    if (!claimed) {
      this.deps.logger.info(
        { event: 'dispatcher_handoff_coalesced', handoff_id: payload.handoffId },
        'Dispatcher handoff already attempted',
      );
      return {
        attempted: false,
        reason: 'ALREADY_ATTEMPTED',
        handoffId: payload.handoffId,
      };
    }

    const twiml = buildStudioHandoffRedirect({
      accountSid,
      flowSid: studioFlowSid,
      payload,
      ...(request.dispatcherEndpoint !== undefined
        ? { dispatcherEndpoint: request.dispatcherEndpoint }
        : {}),
      ...(this.deps.tacVoiceDomain !== undefined
        ? { tacVoiceDomain: this.deps.tacVoiceDomain }
        : {}),
    });
    const attemptStartedMs = this.deps.clock.nowMs();
    try {
      await this.deps.twilio.redirectCall({
        callSid: request.businessCallSid,
        twiml,
      });
    } catch (error: unknown) {
      // Only free the claim when the provider proves the redirect did not
      // land; otherwise a retry could ring the dispatcher twice.
      const released = await this.reconcileAndRelease(
        claimKey,
        request.businessCallSid,
        attemptStartedMs,
      );
      await this.emitSafely(buildHandoffAttemptedEvent(payload, 'FAILED', nowIso));
      this.deps.logger.warn(
        {
          event: 'dispatcher_handoff_redirect_failed',
          campaign_id: request.campaignId,
          target_call_id: request.targetCallId,
          handoff_id: payload.handoffId,
          claim_released: released,
          err: error,
        },
        'Failed to redirect the call into the dispatcher flow',
      );
      return {
        attempted: false,
        reason: 'REDIRECT_FAILED',
        handoffId: payload.handoffId,
      };
    }

    await this.emitSafely(buildHandoffAttemptedEvent(payload, 'REDIRECTED', nowIso));
    this.deps.logger.info(
      {
        event: 'dispatcher_handoff_redirected',
        campaign_id: request.campaignId,
        target_call_id: request.targetCallId,
        handoff_id: payload.handoffId,
      },
      'Redirected the call into the dispatcher flow',
    );
    return { attempted: true, handoffId: payload.handoffId };
  }

  /**
   * Records the dispatcher leg outcome once. A timeout ends the call with a
   * terminal checkpoint instead of ringing the dispatcher a second time.
   */
  public async recordOutcome(request: HandoffOutcomeRequest): Promise<boolean> {
    const nowIso = this.deps.clock.now().toISOString();
    const claimed = await this.deps.db.transaction((tx) =>
      this.deps.idempotencyRepo.tryClaim(
        tx,
        `dispatcher_handoff_outcome:${request.handoffId}:${request.dispatcherOutcome}`,
        'dispatcher_handoff_outcome',
        nowIso,
      ),
    );
    if (!claimed) {
      return false;
    }

    await this.emitSafely(
      buildHandoffResolvedEvent({
        campaignId: request.campaignId,
        targetCallId: request.targetCallId,
        handoffId: request.handoffId,
        dispatcherOutcome: request.dispatcherOutcome,
        occurredAt: nowIso,
      }),
    );
    if (request.dispatcherOutcome === 'TIMED_OUT') {
      try {
        await this.deps.coordinator.endCall?.({
          campaignId: request.campaignId,
          targetCallId: request.targetCallId,
          outcome: 'UNREACHABLE',
          summary: 'Dispatcher did not answer the handoff call',
        });
      } catch (error: unknown) {
        // The dispatcher leg already ended; a stale checkpoint must not make
        // Twilio retry the callback and emit a second outcome event.
        this.deps.logger.warn(
          {
            event: 'handoff_terminal_checkpoint_failed',
            campaign_id: request.campaignId,
            target_call_id: request.targetCallId,
            err: error,
          },
          'Failed to write the terminal checkpoint after a dispatcher timeout',
        );
      }
    }
    return true;
  }

  /**
   * Reconciles an ambiguous redirect failure against the provider. The claim
   * is released only when the call is terminal or provably untouched since the
   * attempt began; anything else stays claimed (fail closed).
   */
  private async reconcileAndRelease(
    claimKey: string,
    callSid: string,
    attemptStartedMs: number,
  ): Promise<boolean> {
    const fetchCall = this.deps.twilio.fetchCall;
    if (fetchCall === undefined) {
      this.deps.logger.warn(
        { event: 'handoff_reconcile_unavailable', call_sid: callSid },
        'Twilio gateway cannot reconcile the call; keeping the handoff claim',
      );
      return false;
    }
    let snapshot: CallSnapshot;
    try {
      snapshot = await fetchCall.call(this.deps.twilio, callSid);
    } catch (error: unknown) {
      this.deps.logger.warn(
        { event: 'handoff_reconcile_failed', call_sid: callSid, err: error },
        'Could not read the call; keeping the handoff claim',
      );
      return false;
    }
    const terminal = TERMINAL_CALL_STATUSES.has(snapshot.status);
    const untouched =
      snapshot.updatedAtMs !== undefined && snapshot.updatedAtMs <= attemptStartedMs;
    if (!terminal && !untouched) {
      this.deps.logger.warn(
        {
          event: 'handoff_reconcile_uncertain',
          call_sid: callSid,
          call_status: snapshot.status,
        },
        'Redirect may have landed; keeping the handoff claim',
      );
      return false;
    }
    await this.deps.db.transaction((tx) =>
      this.deps.idempotencyRepo.release(tx, claimKey),
    );
    return true;
  }

  private async emitSafely(event: CoordinatorEvent): Promise<void> {
    try {
      await this.deps.coordinator.emitEvent(event);
    } catch (error: unknown) {
      this.deps.logger.error(
        { event: 'handoff_event_emit_failed', event_type: event.type, err: error },
        'Failed to persist the handoff event',
      );
    }
  }
}
