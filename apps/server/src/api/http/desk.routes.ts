import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  JoinQueueItemRequestSchema,
  LeaveQueueItemRequestSchema,
  PostDeskMessageRequestSchema,
  type DeskMessageDelivery,
  type EscalationQueueItem,
} from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import type { CheckpointRepo } from '../../infra/db/repositories/checkpoint.repo.js';
import type { DispatcherRepo } from '../../infra/db/repositories/dispatcher.repo.js';
import type { DriverRepo } from '../../infra/db/repositories/driver.repo.js';
import type { EscalationQueueRepo } from '../../infra/db/repositories/escalation-queue.repo.js';
import { InvalidTransitionError, PolicyViolationError } from '../../infra/errors.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import type { ActorRegistry } from '../../modules/call-actor/actor-registry.js';
import type { DeskQueueService } from '../../modules/dispatcher-desk/desk-queue.service.js';
import type { DeskThreadService } from '../../modules/dispatcher-desk/desk-thread.service.js';
import type { DeskJoinService } from '../../modules/dispatcher-desk/desk-join.service.js';
import {
  presentActiveCalls,
  presentDispatcher,
  presentQueueItem,
} from '../../modules/dispatcher-desk/desk-presenter.js';
import { requireApiKeyAuth } from '../auth.js';

const QueueItemParamsSchema = z.object({ itemId: z.string().min(1) });

export interface DeskRoutesOptions {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly threadService: DeskThreadService;
  readonly queueService: DeskQueueService;
  readonly dispatcherRepo: DispatcherRepo;
  readonly queueRepo: EscalationQueueRepo;
  readonly driverRepo?: DriverRepo;
  readonly checkpointRepo?: CheckpointRepo;
  readonly actorRegistry?: ActorRegistry;
  readonly twilioGateway?: TwilioGateway;
  readonly twilioFromNumber?: string;
  readonly outboundSmsEnabled?: boolean;
  readonly deskJoinService: DeskJoinService;
  readonly swarmApiKey: string;
  readonly deskAuthDisabled: boolean;
}

function waitSeconds(arrivedAt: string, nowMs: number): number {
  const arrivedMs = Date.parse(arrivedAt);
  return Number.isNaN(arrivedMs) ? 0 : Math.max(0, Math.floor((nowMs - arrivedMs) / 1000));
}

export function registerDeskRoutes(
  app: FastifyInstance,
  options: DeskRoutesOptions,
): void {
  const nowIso = (): string => options.clock.now().toISOString();
  const requireDeskAuth = (authorizationHeader: string | undefined): void => {
    if (options.deskAuthDisabled) return;
    requireApiKeyAuth(authorizationHeader, options.swarmApiKey);
  };

  const presentOne = async (itemId: string): Promise<EscalationQueueItem> => {
    const snapshot = await options.queueService.listQueue();
    const item = snapshot.items.find((entry) => entry.id === itemId);
    if (item !== undefined) {
      return item;
    }
    const row = await options.db.transaction((tx) =>
      options.queueRepo.findById(tx, itemId),
    );
    if (row === null) {
      throw new InvalidTransitionError('Queue item not found', { item_id: itemId });
    }
    return presentQueueItem(row, {
      position: null,
      waitSeconds: waitSeconds(row.arrived_at, options.clock.nowMs()),
      driverName: null,
    });
  };

  app.get('/v1/desk/queue', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const snapshot = await options.queueService.listQueue();
    const current = nowIso();
    const { onShift, active } = await options.db.transaction(async (tx) => ({
      onShift: await options.dispatcherRepo.listOnShift(tx, current),
      active: await options.dispatcherRepo.listWithActiveCall(tx),
    }));
    return reply.status(200).send({
      on_shift: onShift.map((entry) => presentDispatcher(entry, 'ON_SHIFT')),
      active_calls: presentActiveCalls(active),
      items: snapshot.items,
    });
  });

  app.post('/v1/desk/queue/:itemId/join', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const { itemId } = QueueItemParamsSchema.parse(request.params);
    const body = JoinQueueItemRequestSchema.parse(request.body);
    const result = await options.deskJoinService.join({
      itemId,
      dispatcherId: body.dispatcher_id,
    });
    return reply.status(200).send(result);
  });

  app.post('/v1/desk/queue/:itemId/leave', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const { itemId } = QueueItemParamsSchema.parse(request.params);
    const body = LeaveQueueItemRequestSchema.parse(request.body);
    const result = await options.deskJoinService.leave({
      itemId,
      dispatcherId: body.dispatcher_id,
    });
    let item: EscalationQueueItem;
    try {
      item = await presentOne(itemId);
    } catch (error) {
      if (error instanceof InvalidTransitionError) {
        item = result.item;
      } else {
        throw error;
      }
    }
    return reply.status(200).send({ item, dispatcher: result.dispatcher });
  });

  app.get('/v1/desk/queue/:itemId/thread', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const { itemId } = QueueItemParamsSchema.parse(request.params);
    const messages = await options.threadService.listThread(itemId);
    return reply.status(200).send({ item_id: itemId, messages });
  });

  app.post('/v1/desk/queue/:itemId/thread', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const { itemId } = QueueItemParamsSchema.parse(request.params);
    const body = PostDeskMessageRequestSchema.parse(request.body);
    if (body.author === 'AGENT') {
      throw new PolicyViolationError('Only dispatcher notes can be posted from the desk');
    }
    const message = await options.threadService.postDispatcherNote(itemId, body.body);

    let deliveredVia: DeskMessageDelivery = 'note_only';
    const queueRow = await options.db.transaction((tx) =>
      options.queueRepo.findById(tx, itemId),
    );
    if (queueRow !== null) {
      const actor = options.actorRegistry?.getByCallId(queueRow.call_id);
      if (actor?.relayDispatcherMessage !== undefined) {
        try {
          const spoken = await actor.relayDispatcherMessage(message.body);
          if (spoken) {
            deliveredVia = 'voice';
          }
        } catch (err: unknown) {
          request.log.warn(
            { err, item_id: itemId, call_id: queueRow.call_id },
            'desk_thread_voice_relay_failed',
          );
        }
      }

      if (
        deliveredVia === 'note_only' &&
        options.outboundSmsEnabled === true &&
        options.twilioGateway !== undefined &&
        options.twilioFromNumber !== undefined &&
        options.twilioFromNumber.length > 0
      ) {
        const driverPhone = await options.db.transaction(async (tx) => {
          if (queueRow.driver_id !== null && options.driverRepo !== undefined) {
            const driver = await options.driverRepo.findById(tx, queueRow.driver_id);
            if (driver !== null) return driver.phone_e164;
          }
          if (options.checkpointRepo !== undefined) {
            const cp = await options.checkpointRepo.findById(tx, queueRow.call_id);
            if (cp !== null) return cp.target_phone;
          }
          return null;
        });
        if (driverPhone !== null && /^\+[1-9]\d{1,14}$/u.test(driverPhone)) {
          try {
            await options.twilioGateway.sendSms({
              to: driverPhone,
              from: options.twilioFromNumber,
              body: message.body,
            });
            deliveredVia = 'sms';
          } catch (err: unknown) {
            request.log.warn(
              { err, item_id: itemId, call_id: queueRow.call_id },
              'desk_thread_sms_failed',
            );
          }
        }
      }
    }

    return reply.status(201).send({ ...message, delivered_via: deliveredVia });
  });
}
