import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CallbackQueueItemRequestSchema,
  PostDeskMessageRequestSchema,
  ReassignQueueItemRequestSchema,
  TakeQueueItemRequestSchema,
  type Dispatcher,
  type EscalationQueueItem,
} from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import type { DispatcherRepo } from '../../infra/db/repositories/dispatcher.repo.js';
import type { EscalationQueueRepo } from '../../infra/db/repositories/escalation-queue.repo.js';
import { InvalidTransitionError } from '../../infra/errors.js';
import type { DeskQueueService } from '../../modules/dispatcher-desk/desk-queue.service.js';
import type { DeskThreadService } from '../../modules/dispatcher-desk/desk-thread.service.js';
import {
  presentActiveCalls,
  presentDispatcher,
  presentQueueItem,
} from '../../modules/dispatcher-desk/desk-presenter.js';
import { requireApiKeyAuth } from '../auth.js';

const QueueItemParamsSchema = z.object({ itemId: z.string().min(1) });

/** Five minutes out when the operator does not name a time. */
const DEFAULT_CALLBACK_DELAY_MS = 5 * 60 * 1000;

export interface DeskCallbackScheduler {
  schedule(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly fireAtIso: string;
    readonly reason: string;
  }): Promise<void>;
}

export interface DeskRoutesOptions {
  readonly swarmApiKey: string;
  readonly db: DbClient;
  readonly clock: Clock;
  readonly threadService: DeskThreadService;
  readonly queueService: DeskQueueService;
  readonly dispatcherRepo: DispatcherRepo;
  readonly queueRepo: EscalationQueueRepo;
  readonly scheduleCallback: DeskCallbackScheduler;}

function waitSeconds(arrivedAt: string, nowMs: number): number {
  const arrivedMs = Date.parse(arrivedAt);
  return Number.isNaN(arrivedMs) ? 0 : Math.max(0, Math.floor((nowMs - arrivedMs) / 1000));
}

/**
 * Desk surface for the operator. Every route is API-key guarded and every
 * body is parsed by a shared contract schema before it reaches a service.
 */
export function registerDeskRoutes(
  app: FastifyInstance,
  options: DeskRoutesOptions,
): void {
  const nowIso = (): string => options.clock.now().toISOString();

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
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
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

  app.post('/v1/desk/queue/:itemId/take', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const { itemId } = QueueItemParamsSchema.parse(request.params);
    const body = TakeQueueItemRequestSchema.parse(request.body);
    const { dispatcher } = await options.queueService.takeItem(itemId, body.dispatcher_id);
    const shift = await options.db.transaction((tx) =>
      options.dispatcherRepo.findCurrentShift(tx, dispatcher.id, nowIso()),
    );
    return reply.status(200).send({
      item: await presentOne(itemId),
      dispatcher: presentDispatcher(dispatcher, shift?.state ?? null),
    });
  });

  app.post('/v1/desk/queue/:itemId/reassign', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const { itemId } = QueueItemParamsSchema.parse(request.params);
    const body = ReassignQueueItemRequestSchema.parse(request.body);
    await options.queueService.releaseTake(itemId);
    let dispatcher: Dispatcher | null = null;
    if (body.dispatcher_id !== undefined) {
      const taken = await options.queueService.takeItem(itemId, body.dispatcher_id);
      const shift = await options.db.transaction((tx) =>
        options.dispatcherRepo.findCurrentShift(tx, taken.dispatcher.id, nowIso()),
      );
      dispatcher = presentDispatcher(taken.dispatcher, shift?.state ?? null);
    }
    return reply.status(200).send({ item: await presentOne(itemId), dispatcher });
  });

  app.post('/v1/desk/queue/:itemId/callback', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const { itemId } = QueueItemParamsSchema.parse(request.params);
    const body = CallbackQueueItemRequestSchema.parse(request.body);
    const item = await options.db.transaction((tx) =>
      options.queueRepo.findById(tx, itemId),
    );
    if (item === null) {
      throw new InvalidTransitionError('Queue item not found', { item_id: itemId });
    }
    if (item.campaign_id === null) {
      throw new InvalidTransitionError(
        'Callback needs an item linked to a campaign',
        { item_id: itemId },
      );
    }
    const fireAtIso =
      body.fire_at ??
      new Date(options.clock.nowMs() + DEFAULT_CALLBACK_DELAY_MS).toISOString();
    await options.scheduleCallback.schedule({
      campaignId: item.campaign_id,
      targetCallId: item.call_id,
      fireAtIso,
      reason: item.reason,
    });
    await options.threadService.postAgentContext(
      itemId,
      `Dispatcher scheduled a callback at ${fireAtIso}.`,
    );
    await options.queueService.closeItem(itemId);
    return reply.status(200).send({ item: await presentOne(itemId) });
  });

  app.get('/v1/desk/queue/:itemId/thread', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const { itemId } = QueueItemParamsSchema.parse(request.params);
    const messages = await options.threadService.listThread(itemId);
    return reply.status(200).send({ item_id: itemId, messages });
  });

  app.post('/v1/desk/queue/:itemId/thread', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const { itemId } = QueueItemParamsSchema.parse(request.params);
    const body = PostDeskMessageRequestSchema.parse(request.body);
    const message =
      body.author === 'AGENT'
        ? await options.threadService.postAgentContext(itemId, body.body)
        : await options.threadService.postDispatcherReply(itemId, body.body);
    return reply.status(201).send(message);
  });
}
