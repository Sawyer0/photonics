import type { CoordinatorEvent } from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import {
  DispatcherHandoffRepo,
  UNRESOLVED_HANDOFF_STATUSES,
} from '../../infra/db/repositories/dispatcher-handoff.repo.js';
import type { Logger } from '../../infra/logger.js';
import { buildHandoffResolvedEvent, type DispatcherOutcome } from './handoff-events.js';

export interface HandoffCoordinatorPort {
  emitEvent(event: CoordinatorEvent): Promise<void>;
  endCall?(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly outcome: 'UNREACHABLE';
    readonly summary: string;
  }): Promise<void>;
}

export interface HandoffOutcomeRequest {
  readonly handoffId: string;
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly dispatcherOutcome: DispatcherOutcome;
}

export interface HandoffDeskLifecycle {
  handleTimeoutForCall(callId: string): Promise<{ readonly requeued: boolean }>;
  handleAnsweredForCall?(callId: string): Promise<void>;
}

export interface HandoffOutcomeRecorderDeps {
  readonly clock: Clock;
  readonly db: DbClient;
  readonly handoffRepo: DispatcherHandoffRepo;
  readonly coordinator: HandoffCoordinatorPort;
  readonly logger: Logger;
  readonly deskLifecycle?: HandoffDeskLifecycle;
}

/**
 * Resolves a persisted handoff exactly once. A timeout ends the call with a
 * terminal checkpoint instead of ringing the dispatcher a second time.
 */
export class HandoffOutcomeRecorder {
  private readonly deps: HandoffOutcomeRecorderDeps;

  public constructor(deps: HandoffOutcomeRecorderDeps) {
    this.deps = deps;
  }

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
      this.deps.logger.warn(
        {
          event: 'handoff_outcome_dropped',
          handoff_id: request.handoffId,
          dispatcher_outcome: request.dispatcherOutcome,
        },
        'Handoff was already resolved or no longer accepts an outcome',
      );
      return false;
    }

    try {
      await this.deps.coordinator.emitEvent(
        buildHandoffResolvedEvent({
          campaignId: request.campaignId,
          targetCallId: request.targetCallId,
          handoffId: request.handoffId,
          dispatcherOutcome: request.dispatcherOutcome,
          occurredAt: nowIso,
        }),
      );
    } catch (error: unknown) {
      this.deps.logger.error(
        { event: 'handoff_event_emit_failed', event_type: 'HANDOFF_RESOLVED', err: error },
        'Failed to persist the handoff outcome event',
      );
    }
    if (request.dispatcherOutcome === 'TIMED_OUT') {
      let recovered = false;
      if (this.deps.deskLifecycle !== undefined) {
        try {
          recovered = (
            await this.deps.deskLifecycle.handleTimeoutForCall(
              request.targetCallId,
            )
          ).requeued;
        } catch (error: unknown) {
          this.deps.logger.warn(
            {
              event: 'handoff_timeout_recovery_failed',
              campaign_id: request.campaignId,
              target_call_id: request.targetCallId,
              err: error,
            },
            'Failed to requeue the timed-out handoff item',
          );
        }
      }
      if (!recovered) {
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
    }
    if (request.dispatcherOutcome === 'ANSWERED') {
      try {
        await this.deps.deskLifecycle?.handleAnsweredForCall?.(
          request.targetCallId,
        );
      } catch (error: unknown) {
        this.deps.logger.warn(
          {
            event: 'handoff_answered_cleanup_failed',
            campaign_id: request.campaignId,
            target_call_id: request.targetCallId,
            err: error,
          },
          'Failed to close the desk item after an answered handoff',
        );
      }
    }
    return true;
  }
}
