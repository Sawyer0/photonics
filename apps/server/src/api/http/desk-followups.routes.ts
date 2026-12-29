import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CancelFollowupResponseSchema,
  DeskFollowupsResponseSchema,
} from '@swarm-voice/contracts';
import type { DeskFollowupsService } from '../../modules/dispatcher-desk/desk-followups.service.js';
import { requireApiKeyAuth } from '../auth.js';

const FollowupParamsSchema = z.object({ timerId: z.string().min(1) });

export interface DeskFollowupsRoutesOptions {
  readonly followupsService: DeskFollowupsService;
  readonly swarmApiKey: string;
  readonly deskAuthDisabled: boolean;
}

export function registerDeskFollowupsRoutes(
  app: FastifyInstance,
  options: DeskFollowupsRoutesOptions,
): void {
  const requireDeskAuth = (authorizationHeader: string | undefined): void => {
    if (options.deskAuthDisabled) return;
    requireApiKeyAuth(authorizationHeader, options.swarmApiKey);
  };

  app.get('/v1/desk/followups', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const data = await options.followupsService.listFollowups();
    return reply.status(200).send(DeskFollowupsResponseSchema.parse(data));
  });

  app.post('/v1/desk/followups/:timerId/cancel', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const { timerId } = FollowupParamsSchema.parse(request.params);
    const result = await options.followupsService.cancelCallback(timerId);
    return reply.status(200).send(CancelFollowupResponseSchema.parse(result));
  });
}
