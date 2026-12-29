import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  BrowserLineEndpointSchema,
  CreateDispatcherRequestSchema,
  CreateDriverRequestSchema,
  ShiftToggleRequestSchema,
  normalizeEndpointAddress,
  type Dispatcher,
} from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import type { DispatcherRepo } from '../../infra/db/repositories/dispatcher.repo.js';
import type { DriverRepo } from '../../infra/db/repositories/driver.repo.js';
import {
  InvalidTransitionError,
  LockConflictError,
  PolicyViolationError,
} from '../../infra/errors.js';
import type { DeskShiftService } from '../../modules/dispatcher-desk/desk-shift.service.js';
import {
  presentDispatcher,
  presentDriver,
} from '../../modules/dispatcher-desk/desk-presenter.js';
import { requireApiKeyAuth } from '../auth.js';

const DispatcherParamsSchema = z.object({ dispatcherId: z.string().min(1) });
const DriverParamsSchema = z.object({ driverId: z.string().min(1) });

export interface DeskRosterRoutesOptions {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly dispatcherRepo: DispatcherRepo;
  readonly driverRepo: DriverRepo;
  readonly shiftService: DeskShiftService;
  readonly swarmApiKey: string;
  readonly deskAuthDisabled: boolean;
}

/** Driver roster and dispatcher shift surface for the desk. */
export function registerDeskRosterRoutes(
  app: FastifyInstance,
  options: DeskRosterRoutesOptions,
): void {
  const nowIso = (): string => options.clock.now().toISOString();
  const requireDeskAuth = (authorizationHeader: string | undefined): void => {
    if (options.deskAuthDisabled) return;
    requireApiKeyAuth(authorizationHeader, options.swarmApiKey);
  };

  app.get('/v1/desk/drivers', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const drivers = await options.db.transaction((tx) =>
      options.driverRepo.listAll(tx),
    );
    return reply.status(200).send({ drivers: drivers.map(presentDriver) });
  });

  app.post('/v1/desk/drivers', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const body = CreateDriverRequestSchema.parse(request.body);
    const trimmedPhone = body.phone.trim();
    const browserLine = BrowserLineEndpointSchema.safeParse(trimmedPhone);
    const normalized = browserLine.success ? null : normalizeEndpointAddress(trimmedPhone);
    const endpoint = browserLine.success
      ? browserLine.data
      : normalized !== null && normalized.kind === 'phone'
        ? normalized.address
        : null;
    if (endpoint === null) {
      throw new PolicyViolationError(
        'Driver endpoint must be a valid E.164 number or client:browser-line-<N>',
      );
    }
    const id = `drv_${randomUUID()}`;
    const created = await options.db.transaction((tx) =>
      options.driverRepo.insert(tx, {
        id,
        phoneE164: endpoint,
        displayName: body.display_name,
        carrier: body.carrier ?? null,
        loadId: body.load_id ?? null,
        lane: body.lane ?? null,
        nowIso: nowIso(),
      }),
    );
    if (!created) {
      throw new LockConflictError('That number already belongs to another driver', {
        phone: endpoint,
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
    requireDeskAuth(request.headers.authorization);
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
    requireDeskAuth(request.headers.authorization);
    const current = nowIso();
    const dispatchers = await options.db.transaction(async (tx) => {
      const rows = await options.dispatcherRepo.listAll(tx);
      const presented: Dispatcher[] = [];
      for (const row of rows) {
        const shift = await options.dispatcherRepo.findCurrentShift(
          tx,
          row.id,
          current,
        );
        presented.push(presentDispatcher(row, shift?.state ?? null));
      }
      return presented;
    });
    return reply.status(200).send({ dispatchers });
  });

  app.post('/v1/desk/dispatchers', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const body = CreateDispatcherRequestSchema.parse(request.body);
    const id = `dsp_${randomUUID()}`;
    const slug = body.display_name
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-|-$/gu, '');
    const userKey = body.user_key ?? (slug.length > 0 ? slug : id);
    const current = nowIso();
    await options.db.transaction((tx) =>
      options.dispatcherRepo.upsert(tx, {
        id,
        userKey,
        displayName: body.display_name,
        laneSet: body.lane_set ?? [],
        nowIso: current,
      }),
    );
    await options.shiftService.setShiftState(id, 'ON_SHIFT');
    const row = await options.db.transaction((tx) =>
      options.dispatcherRepo.findById(tx, id),
    );
    if (row === null) {
      throw new InvalidTransitionError('Dispatcher vanished after creation');
    }
    return reply.status(201).send(presentDispatcher(row, 'ON_SHIFT'));
  });

  app.post('/v1/desk/dispatchers/:dispatcherId/shift', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const { dispatcherId } = DispatcherParamsSchema.parse(request.params);
    const body = ShiftToggleRequestSchema.parse(request.body);
    await options.shiftService.setShiftState(dispatcherId, body.state);
    const current = nowIso();
    const dispatcher = await options.db.transaction(async (tx) => {
      const row = await options.dispatcherRepo.findById(tx, dispatcherId);
      const shift = await options.dispatcherRepo.findCurrentShift(
        tx,
        dispatcherId,
        current,
      );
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
    return reply.status(200).send({ dispatcher });
  });
}
