import type { CoordinatorEvent, SharedBlackboard } from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import {
  DispatcherHandoffRepo,
  UNRESOLVED_HANDOFF_STATUSES,
} from '../../infra/db/repositories/dispatcher-handoff.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import {
  buildHandoffAttemptedEvent,
  buildHandoffResolvedEvent,
  type DispatcherOutcome,
} from './handoff-events.js';
import { buildHandoffPayload, type HandoffMode, type HandoffPayload } from './handoff-payload.js';
import { reconcileRedirect } from './handoff-reconciliation.js';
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
  readonly handoffRepo: DispatcherHandoffRepo;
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
        | 'REDIRECT_FAILED'
        | 'REDIRECT_UNCERTAIN';
      readonly handoffId?: string;
    };

export interface HandoffOutcomeRequest {
  readonly handoffId: string;
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly dispatcherOutcome: DispatcherOutcome;
}

/**
 * Owns the dispatcher handoff attempt: one redirect of the live business call
 * into the Studio Flow, durably recorded so a retry can never ring twice. An
 * ambiguous redirect stays UNCERTAIN until the dispatcher callback resolves it.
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
    const claimed = await this.deps.db.transaction((tx) =>
      this.deps.handoffRepo.claimOrRetry(tx, {
        handoffId: payload.handoffId,
        campaignId: request.campaignId,
        targetCallId: request.targetCallId,
        businessCallSid: request.businessCallSid,
        escalationReason: request.escalationReason,
        mode: this.deps.mode,
        payloadJson: JSON.stringify(request),
        nowIso,
      }),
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
      return this.handleRedirectFailure({
        request,
        payload,
        attemptStartedMs,
        nowIso,
        error,
      });
    }

    await this.markStatus(payload.handoffId, 'REDIRECTED', nowIso);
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
    const resolved = await this.deps.db.transaction((tx) =>
      this.deps.handoffRepo.markStatus(tx, {
        handoffId: request.handoffId,
        from: UNRESOLVED_HANDOFF_STATUSES,
        to: request.dispatcherOutcome,
        nowIso,
      }),
    );
    if (!resolved) {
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

  private async handleRedirectFailure(params: {
    readonly request: HandoffRequest;
    readonly payload: HandoffPayload;
    readonly attemptStartedMs: number;
    readonly nowIso: string;
    readonly error: unknown;
  }): Promise<HandoffAttemptResult> {
    const { request, payload, attemptStartedMs, nowIso, error } = params;
    const reconciliation = await reconcileRedirect({
      twilio: this.deps.twilio,
      logger: this.deps.logger,
      callSid: request.businessCallSid,
      attemptStartedMs,
    });
    const proven = reconciliation === 'PROVEN_NOT_REDIRECTED';
    await this.markStatus(payload.handoffId, proven ? 'FAILED' : 'UNCERTAIN', nowIso);
    await this.emitSafely(
      buildHandoffAttemptedEvent(
        payload,
        proven ? 'FAILED' : 'UNCERTAIN',
        nowIso,
      ),
    );
    this.deps.logger.warn(
      {
        event: 'dispatcher_handoff_redirect_failed',
        campaign_id: request.campaignId,
        target_call_id: request.targetCallId,
        handoff_id: payload.handoffId,
        reconciled: reconciliation,
        err: error,
      },
      'Failed to redirect the call into the dispatcher flow',
    );
    return {
      attempted: false,
      reason: proven ? 'REDIRECT_FAILED' : 'REDIRECT_UNCERTAIN',
      handoffId: payload.handoffId,
    };
  }

  private async markStatus(
    handoffId: string,
    to: 'REDIRECTED' | 'FAILED' | 'UNCERTAIN',
    nowIso: string,
  ): Promise<void> {
    await this.deps.db.transaction((tx) =>
      this.deps.handoffRepo.markStatus(tx, {
        handoffId,
        from: ['PENDING'],
        to,
        nowIso,
      }),
    );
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
