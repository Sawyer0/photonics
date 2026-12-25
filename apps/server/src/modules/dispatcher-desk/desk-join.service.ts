import type { Dispatcher, EscalationQueueItem } from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import { InvalidTransitionError } from '../../infra/errors.js';
import type { Logger } from '../../infra/logger.js';
import type { CheckpointRepo } from '../../infra/db/repositories/checkpoint.repo.js';
import type { DispatcherRepo } from '../../infra/db/repositories/dispatcher.repo.js';
import type { EscalationQueueRepo } from '../../infra/db/repositories/escalation-queue.repo.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import type { ActorRegistry } from '../call-actor/actor-registry.js';
import { presentDispatcher, presentQueueItem } from './desk-presenter.js';
import type { DeskQueueService } from './desk-queue.service.js';
import type { DeskThreadService } from './desk-thread.service.js';

export const DISPATCHER_IDENTITY_PREFIX = 'dispatcher_';

export function buildDispatcherIdentity(dispatcherId: string): string {
  return `${DISPATCHER_IDENTITY_PREFIX}${dispatcherId}`;
}

export function parseDispatcherIdentity(from: string): string | null {
  const raw = from.startsWith('client:') ? from.slice('client:'.length) : from;
  if (!raw.startsWith(DISPATCHER_IDENTITY_PREFIX)) {
    return null;
  }
  const id = raw.slice(DISPATCHER_IDENTITY_PREFIX.length);
  return id.length > 0 ? id : null;
}

export interface DeskJoinServiceDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly queueService: DeskQueueService;
  readonly threadService: DeskThreadService;
  readonly queueRepo: EscalationQueueRepo;
  readonly dispatcherRepo: DispatcherRepo;
  readonly checkpointRepo: CheckpointRepo;
  readonly actorRegistry: ActorRegistry;
  readonly twilioGateway: TwilioGateway;
}

export interface DeskJoinResult {
  readonly item: EscalationQueueItem;
  readonly dispatcher: Dispatcher;
  readonly token: string;
  readonly identity: string;
}

export interface DeskLeaveResult {
  readonly item: EscalationQueueItem;
  readonly dispatcher: Dispatcher;
}

export type DeskJoinTwimlPlan =
  | { readonly kind: 'JOIN'; readonly conferenceName: string }
  | { readonly kind: 'REFUSED'; readonly spoken: string };


export class DeskJoinService {
  private readonly deps: DeskJoinServiceDeps;

  public constructor(deps: DeskJoinServiceDeps) {
    this.deps = deps;
  }

  private async getPresentedItem(itemId: string): Promise<EscalationQueueItem> {
    const snapshot = await this.deps.queueService.listQueue();
    const item = snapshot.items.find((entry) => entry.id === itemId);
    if (item) return item;
    const row = await this.deps.db.transaction((tx) => this.deps.queueRepo.findById(tx, itemId));
    if (!row) {
      throw new InvalidTransitionError('Queue item not found', { item_id: itemId });
    }
    // closed or not in open list; present minimally
    return presentQueueItem(row, { position: null, waitSeconds: 0, driverName: null });
  }

  private async getDispatcher(dispatcherId: string): Promise<Dispatcher> {
    const nowIso = this.deps.clock.now().toISOString();
    return this.deps.db.transaction(async (tx) => {
      const row = await this.deps.dispatcherRepo.findById(tx, dispatcherId);
      if (!row) {
        throw new InvalidTransitionError('Dispatcher not found', { dispatcher_id: dispatcherId });
      }
      const shift = await this.deps.dispatcherRepo.findCurrentShift(tx, dispatcherId, nowIso);
      return presentDispatcher(row, shift?.state ?? null);
    });
  }

  public async join(input: { itemId: string; dispatcherId: string }): Promise<DeskJoinResult> {
    const row = await this.deps.db.transaction((tx) => this.deps.queueRepo.findById(tx, input.itemId));
    if (!row) {
      throw new InvalidTransitionError('Queue item not found', { item_id: input.itemId });
    }
    if (row.state === 'CLOSED') {
      throw new InvalidTransitionError('Cannot join a closed desk item', { item_id: input.itemId });
    }
    if (row.state === 'CLAIMED' && row.claimed_by !== input.dispatcherId) {
      throw new InvalidTransitionError('Queue item is claimed by another dispatcher', {
        item_id: input.itemId,
        claimed_by: row.claimed_by,
      });
    }

    let tookItem = false;
    let claimedActiveCallOnly = false;
    if (row.state === 'QUEUED') {
      await this.deps.queueService.takeItem(input.itemId, input.dispatcherId);
      tookItem = true;
    } else {
      // CLAIMED by this dispatcher: ensure not holding another active call
      const dispatcherRow = await this.deps.db.transaction((tx) =>
        this.deps.dispatcherRepo.findById(tx, input.dispatcherId),
      );
      if (!dispatcherRow) {
        throw new InvalidTransitionError('Dispatcher not found', { dispatcher_id: input.dispatcherId });
      }
      if (dispatcherRow.active_call_id !== null && dispatcherRow.active_call_id !== row.call_id) {
        throw new InvalidTransitionError('Dispatcher already has an active call on another call', {
          dispatcher_id: input.dispatcherId,
          active_call_id: dispatcherRow.active_call_id,
        });
      }
      if (dispatcherRow.active_call_id === null) {
        const nowIso = this.deps.clock.now().toISOString();
        await this.deps.db.transaction(async (tx) => {
          await this.deps.dispatcherRepo.claimActiveCall(tx, {
            dispatcherId: input.dispatcherId,
            callId: row.call_id,
            nowIso,
          });
        });
        claimedActiveCallOnly = true;
      }
    }

    const identity = buildDispatcherIdentity(input.dispatcherId);
    let token: string;
    try {
      token = await this.deps.twilioGateway.mintVoiceToken(identity);
    } catch (error) {
      // Roll back claim so the dispatcher/queue are not stranded.
      try {
        if (tookItem) {
          await this.deps.queueService.releaseTake(input.itemId);
        } else if (claimedActiveCallOnly) {
          const nowIso = this.deps.clock.now().toISOString();
          await this.deps.db.transaction(async (tx) => {
            await this.deps.dispatcherRepo.releaseActiveCall(tx, {
              dispatcherId: input.dispatcherId,
              callId: row.call_id,
              nowIso,
            });
          });
        }
      } catch (rollbackError: unknown) {
        this.deps.logger.warn(
          { err: rollbackError, event: 'desk_join_rollback_failed', item_id: input.itemId, dispatcher_id: input.dispatcherId },
          'Failed to roll back desk join claim after token mint failure',
        );
      }
      throw error;
    }

    const item = await this.getPresentedItem(input.itemId);
    const dispatcher = await this.getDispatcher(input.dispatcherId);
    return { item, dispatcher, token, identity };
  }

  public async leave(input: { itemId: string; dispatcherId: string }): Promise<DeskLeaveResult> {
    const row = await this.deps.db.transaction((tx) => this.deps.queueRepo.findById(tx, input.itemId));
    if (!row || row.state !== 'CLAIMED' || row.claimed_by !== input.dispatcherId) {
      throw new InvalidTransitionError('Queue item is not claimed by this dispatcher', {
        item_id: input.itemId,
        dispatcher_id: input.dispatcherId,
      });
    }
    // Flush any buffered notes before posting leave marker / closing.
    const actor = this.deps.actorRegistry.getByCallId(row.call_id);
    if (actor?.stopNoteTaker) {
      try {
        await actor.stopNoteTaker();
      } catch (err: unknown) {
        this.deps.logger.warn({ err, event: 'desk_note_stop_failed', item_id: input.itemId }, 'Failed to stop note taker');
      }
    }
    // Post note before closing (thread refuses posts to closed items)
    try {
      await this.deps.threadService.postAgentNote(input.itemId, 'The dispatcher left the call.');
    } catch (err: unknown) {
      this.deps.logger.warn({ err, event: 'desk_leave_note_failed', item_id: input.itemId }, 'Failed to post leave note');
    }

    const checkpoint = await this.deps.checkpointRepo.findById(this.deps.db, row.call_id);
    if (checkpoint?.conference_name) {
      try {
        await this.deps.twilioGateway.completeConference(checkpoint.conference_name);
      } catch (err: unknown) {
        this.deps.logger.warn(
          { err, event: 'desk_complete_conference_failed', item_id: input.itemId, conference_name: checkpoint.conference_name },
          'Failed to complete conference on leave',
        );
      }
    }

    await this.deps.queueService.closeItem(input.itemId);
    const nowIso = this.deps.clock.now().toISOString();
    await this.deps.db.transaction(async (tx) => {
      const dispatcherRow = await this.deps.dispatcherRepo.findById(tx, input.dispatcherId);
      if (dispatcherRow?.active_call_id === row.call_id) {
        await this.deps.dispatcherRepo.releaseActiveCall(tx, {
          dispatcherId: input.dispatcherId,
          callId: row.call_id,
          nowIso,
        });
      }
    });

    const item = await this.getPresentedItem(input.itemId);
    const dispatcher = await this.getDispatcher(input.dispatcherId);
    return { item, dispatcher };
  }

  public async resolveJoinTwiml(input: { itemId: string; from: string }): Promise<DeskJoinTwimlPlan> {
    const dispatcherId = parseDispatcherIdentity(input.from);
    if (dispatcherId === null) {
      return { kind: 'REFUSED', spoken: 'This call cannot be joined from the desk.' };
    }
    const item = await this.deps.db.transaction((tx) => this.deps.queueRepo.findById(tx, input.itemId));
    if (!item || item.state === 'CLOSED' || item.claimed_by !== dispatcherId) {
      return { kind: 'REFUSED', spoken: 'This call is not assigned to you.' };
    }
    const checkpoint = await this.deps.checkpointRepo.findById(this.deps.db, item.call_id);
    if (!checkpoint?.conference_name || !checkpoint.twilio_call_sid) {
      return { kind: 'REFUSED', spoken: 'This call is no longer available.' };
    }

    let participants: readonly { callSid: string; to: string | null }[];
    try {
      participants = await this.deps.twilioGateway.listConferenceParticipants({ conferenceSid: checkpoint.conference_name });
    } catch (err: unknown) {
      this.deps.logger.warn({ err, event: 'desk_join_list_participants_failed', item_id: input.itemId }, 'Failed to list conference participants');
      return { kind: 'REFUSED', spoken: 'This call is no longer available.' };
    }
    const driverPresent = participants.some((p) => p.callSid === checkpoint.twilio_call_sid);
    if (!driverPresent) {
      return { kind: 'REFUSED', spoken: 'This call has ended.' };
    }

    // Side effects: best-effort, never strand the driver.
    try {
      await this.deps.twilioGateway.setParticipantHold({
        conferenceSid: checkpoint.conference_name,
        callSid: checkpoint.twilio_call_sid,
        hold: false,
      });
    } catch (err: unknown) {
      this.deps.logger.warn({ err, event: 'desk_join_unhold_failed', item_id: input.itemId }, 'Failed to unhold driver');
    }

    const aiParticipant = participants.find((p) => (p.to ?? '').startsWith('app:'));
    if (aiParticipant) {
      try {
        await this.deps.twilioGateway.setParticipantMuted({
          conferenceSid: checkpoint.conference_name,
          callSid: aiParticipant.callSid,
          muted: true,
        });
      } catch (err: unknown) {
        this.deps.logger.warn({ err, event: 'desk_join_mute_failed', item_id: input.itemId }, 'Failed to mute AI participant');
      }
    } else {
      this.deps.logger.warn({ event: 'desk_join_ai_participant_missing', item_id: input.itemId }, 'AI participant not found in conference');
    }

    const actor = this.deps.actorRegistry.getByCallId(item.call_id);
    if (actor?.enterNoteTakerMode) {
      actor.enterNoteTakerMode({
        postNote: async (body: string) => {
          try {
            await this.deps.threadService.postAgentNote(item.id, body);
          } catch (err: unknown) {
            this.deps.logger.warn({ err, event: 'desk_note_post_failed', item_id: item.id }, 'Failed to post desk note');
          }
        },
      });
    } else {
      this.deps.logger.warn({ event: 'desk_join_actor_missing', item_id: input.itemId, call_id: item.call_id }, 'No live actor for joined call');
    }

    try {
      await this.deps.threadService.postAgentNote(item.id, 'The dispatcher joined the call.');
    } catch (err: unknown) {
      this.deps.logger.warn({ err, event: 'desk_join_note_failed', item_id: input.itemId }, 'Failed to post join note');
    }

    return { kind: 'JOIN', conferenceName: checkpoint.conference_name };
  }

  public async handleCallEnded(input: { callId: string }): Promise<void> {
    const item = await this.deps.db.transaction((tx) =>
      this.deps.queueRepo.findLatestOpenByCallId(tx, input.callId),
    );
    if (!item) {
      return;
    }
    const actor = this.deps.actorRegistry.getByCallId(input.callId);
    if (actor?.stopNoteTaker) {
      try {
        await actor.stopNoteTaker();
      } catch (err: unknown) {
        this.deps.logger.warn({ err, event: 'desk_note_stop_failed', item_id: item.id, call_id: input.callId }, 'Failed to stop note taker');
      }
    }
    try {
      await this.deps.threadService.postAgentNote(item.id, 'The call ended.');
    } catch (err: unknown) {
      this.deps.logger.warn({ err, event: 'desk_call_ended_note_failed', item_id: item.id }, 'Failed to post call-ended note');
    }
    const closed = await this.deps.queueService.closeItem(item.id);
    if (!closed) {
      // closeItem releases dispatcher active call when it closes; if already closed, ensure release
      const claimedBy = item.claimed_by;
      if (claimedBy !== null) {
        const nowIso = this.deps.clock.now().toISOString();
        await this.deps.db.transaction(async (tx) => {
          await this.deps.dispatcherRepo.releaseActiveCall(tx, {
            dispatcherId: claimedBy,
            callId: item.call_id,
            nowIso,
          });
        });
      }
    }
    this.deps.logger.info(
      { event: 'desk_call_ended_cleanup', item_id: item.id, call_id: input.callId, closed },
      'Cleaned up desk item after call ended',
    );
  }
}
