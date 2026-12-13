import type { CoordinatorEvent } from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import { toUtcIso } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import { DispatcherHandoffRepo } from '../../infra/db/repositories/dispatcher-handoff.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import { buildHandoffAttemptedEvent } from './handoff-events.js';
import type {
  HandoffAttemptResult,
  HandoffRequest,
} from './handoff-attempt-contracts.js';
import {
  HandoffOutcomeRecorder,
  type HandoffCoordinatorPort,
  type HandoffDeskLifecycle,
  type HandoffOutcomeRequest,
} from './handoff-outcome-recorder.js';
import {
  buildHandoffPayload,
  type HandoffMode,
  type HandoffPayload,
} from './handoff-payload.js';
import { reconcileRedirect } from './handoff-reconciliation.js';
import { buildStudioHandoffRedirect } from './studio-handoff-twiml.js';

export type {
  HandoffCoordinatorPort,
  HandoffOutcomeRequest,
} from './handoff-outcome-recorder.js';
export type {
  HandoffAttemptResult,
  HandoffRequest,
} from './handoff-attempt-contracts.js';

export interface DispatcherHandoffDeps {
  readonly clock: Clock;
  readonly db: DbClient;
  readonly handoffRepo: DispatcherHandoffRepo;
  readonly twilio: TwilioGateway;
  readonly coordinator: HandoffCoordinatorPort;
  readonly logger: Logger;
  readonly mode: HandoffMode;
  readonly staleAfterSec: number;
  readonly sipOriginationUri?: string;
  readonly accountSid?: string;
  readonly studioFlowSid?: string;
  readonly tacVoiceDomain?: string;
  readonly deskLifecycle?: HandoffDeskLifecycle;
}

/**
 * Owns the dispatcher handoff attempt: one redirect of the live business call
 * into the Studio Flow, durably recorded so a retry can never ring twice. An
 * ambiguous redirect stays UNCERTAIN until the dispatcher callback resolves it.
 */
export class DispatcherHandoff {
  private readonly deps: DispatcherHandoffDeps;
  private readonly outcomeRecorder: HandoffOutcomeRecorder;

  public constructor(deps: DispatcherHandoffDeps) {
    this.deps = deps;
    this.outcomeRecorder = new HandoffOutcomeRecorder({
      clock: deps.clock,
      db: deps.db,
      handoffRepo: deps.handoffRepo,
      coordinator: deps.coordinator,
      logger: deps.logger,
      ...(deps.deskLifecycle !== undefined
        ? { deskLifecycle: deps.deskLifecycle }
        : {}),
    });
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
      ...(request.dispatcherEndpointKind !== undefined
        ? { dispatcherEndpointKind: request.dispatcherEndpointKind }
        : {}),
      ...(this.deps.sipOriginationUri !== undefined
        ? { dispatcherSipDomain: this.deps.sipOriginationUri }
        : {}),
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

  /** Records the dispatcher leg outcome exactly once. */
  public recordOutcome(request: HandoffOutcomeRequest): Promise<boolean> {
    return this.outcomeRecorder.recordOutcome(request);
  }

  /**
   * Moves attempts that stopped moving to STALE so a later retry or callback
   * can resolve them. Without this a failed redirect with no callback would
   * strand the driver forever.
   */
  public async reapStaleAttempts(): Promise<number> {
    const nowIso = this.deps.clock.now().toISOString();
    const staleBeforeIso = toUtcIso(
      this.deps.clock.nowMs() - this.deps.staleAfterSec * 1000,
    );
    return this.deps.db.transaction((tx) =>
      this.deps.handoffRepo.markStale(tx, { nowIso, staleBeforeIso }),
    );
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
    const updated = await this.deps.db.transaction((tx) =>
      this.deps.handoffRepo.markStatus(tx, {
        handoffId,
        from: ['PENDING'],
        to,
        nowIso,
      }),
    );
    if (!updated) {
      this.deps.logger.warn(
        { event: 'handoff_status_transition_dropped', handoff_id: handoffId, to },
        'Handoff row changed before the transition; keeping the newer status',
      );
    }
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
