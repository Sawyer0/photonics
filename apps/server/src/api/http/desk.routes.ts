import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CallbackQueueItemRequestSchema,
  CreateDriverRequestSchema,
  PostDeskMessageRequestSchema,
  ReassignQueueItemRequestSchema,
  ShiftToggleRequestSchema,
  TakeQueueItemRequestSchema,
  normalizeEndpointAddress,
  type Dispatcher,
  type EscalationQueueItem,
} from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import type { DispatcherRepo } from '../../infra/db/repositories/dispatcher.repo.js';
import type { DriverRepo } from '../../infra/db/repositories/driver.repo.js';
import type { EscalationQueueRepo } from '../../infra/db/repositories/escalation-queue.repo.js';
import {
  InvalidTransitionError,
  LockConflictError,
  PolicyViolationError,
} from '../../infra/errors.js';
import type { DeskQueueService } from '../../modules/dispatcher-desk/desk-queue.service.js';
import type { DeskShiftService } from '../../modules/dispatcher-desk/desk-shift.service.js';
import type { DeskThreadService } from '../../modules/dispatcher-desk/desk-thread.service.js';
import {
  presentActiveCalls,
  presentDispatcher,
  presentDriver,
  presentQueueItem,
} from '../../modules/dispatcher-desk/desk-presenter.js';
import { requireApiKeyAuth } from '../auth.js';

const QueueItemParamsSchema = z.object({ itemId: z.string().min(1) });
const DispatcherParamsSchema = z.object({ dispatcherId: z.string().min(1) });
const DriverParamsSchema = z.object({ driverId: z.string().min(1) });

export interface DeskRoutesOptions {
  readonly swarmApiKey: string;
  readonly db: DbClient;
  readonly clock: Clock;
  readonly threadService: DeskThreadService;
  readonly queueService: DeskQueueService;
  readonly shiftService: DeskShiftService;
  readonly dispatcherRepo: DispatcherRepo;
  readonly driverRepo: DriverRepo;
  readonly queueRepo: EscalationQueueRepo;
}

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
    const when = body.fire_at ?? 'the next available time';
    await options.threadService.postAgentContext(
      itemId,
      `Dispatcher requested a callback at ${when}.`,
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

  app.get('/v1/desk/drivers', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const drivers = await options.db.transaction((tx) =>
      options.driverRepo.listAll(tx),
    );
    return reply.status(200).send({ drivers: drivers.map(presentDriver) });
  });

  app.post('/v1/desk/drivers', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const body = CreateDriverRequestSchema.parse(request.body);
    const normalized = normalizeEndpointAddress(body.phone);
    if (normalized === null || normalized.kind !== 'phone') {
      throw new PolicyViolationError('Driver phone must be a valid E.164 number');
    }
    const id = `drv_${randomUUID()}`;
    const created = await options.db.transaction((tx) =>
      options.driverRepo.insert(tx, {
        id,
        phoneE164: normalized.address,
        displayName: body.display_name,
        carrier: body.carrier ?? null,
        loadId: body.load_id ?? null,
        lane: body.lane ?? null,
        nowIso: nowIso(),
      }),
    );
    if (!created) {
      throw new LockConflictError('That number already belongs to another driver', {
        phone: normalized.address,
      });
    }
    const row = await options.db.transaction((tx) =>
      options.driverRepo.findById(tx, id),
    );
    if (row === null) {
      throw new InvalidTransitionError('Driver vanished after creation');
    }
    return reply.status(201).send(presentDriver(row));
  });

  app.delete('/v1/desk/drivers/:driverId', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const { driverId } = DriverParamsSchema.parse(request.params);
    const removed = await options.db.transaction((tx) =>
      options.driverRepo.deleteById(tx, driverId),
    );
    if (!removed) {
      throw new InvalidTransitionError('Driver not found', { driver_id: driverId });
    }
    return reply.status(204).send();
  });

  app.get('/v1/desk/dispatchers', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const current = nowIso();
    const dispatchers = await options.db.transaction(async (tx) => {
      const rows = await options.dispatcherRepo.listAll(tx);
      const presented: Dispatcher[] = [];
      for (const row of rows) {
        const shift = await options.dispatcherRepo.findCurrentShift(tx, row.id, current);
        presented.push(presentDispatcher(row, shift?.state ?? null));
      }
      return presented;
    });
    return reply.status(200).send({ dispatchers });
  });

  app.post('/v1/desk/dispatchers/:dispatcherId/shift', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const { dispatcherId } = DispatcherParamsSchema.parse(request.params);
    const body = ShiftToggleRequestSchema.parse(request.body);
    const result = await options.shiftService.setShiftState(dispatcherId, body.state);
    const current = nowIso();
    const dispatcher = await options.db.transaction(async (tx) => {
      const row = await options.dispatcherRepo.findById(tx, dispatcherId);
      const shift = await options.dispatcherRepo.findCurrentShift(tx, dispatcherId, current);
      if (row === null) {
        return null;
      }
      return presentDispatcher(row, shift?.state ?? null);
    });
    if (dispatcher === null) {
      throw new InvalidTransitionError('Dispatcher not found', {
        dispatcher_id: dispatcherId,
      });
    }
    return reply.status(200).send({
      dispatcher,
      retargeted_items: result.retargetedItems,
    });
  });
}
