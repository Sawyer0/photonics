import type { FastifyInstance } from 'fastify';
import {
  ActiveCheckinRoundResponseSchema,
  StartCheckinRoundRequestSchema,
  StartCheckinRoundResponseSchema,
} from '@swarm-voice/contracts';
import type { CheckinRoundService } from '../../modules/dispatcher-desk/checkin-round.service.js';
import { requireApiKeyAuth } from '../auth.js';

export interface DeskRoundsRoutesOptions {
  readonly roundService: CheckinRoundService;
  readonly swarmApiKey: string;
  readonly deskAuthDisabled: boolean;
}

export function registerDeskRoundsRoutes(
  app: FastifyInstance,
  options: DeskRoundsRoutesOptions,
): void {
  const requireDeskAuth = (authorizationHeader: string | undefined): void => {
    if (options.deskAuthDisabled) return;
    requireApiKeyAuth(authorizationHeader, options.swarmApiKey);
  };

  app.get('/v1/desk/rounds/active', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const round = await options.roundService.getActiveRound();
    return reply.status(200).send(ActiveCheckinRoundResponseSchema.parse({ round }));
  });

  app.post('/v1/desk/rounds', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const body = StartCheckinRoundRequestSchema.parse(request.body ?? {});
    const result = await options.roundService.startRound({
      milestone: body.milestone,
      ...(body.driver_ids !== undefined ? { driverIds: body.driver_ids } : {}),
    });
    return reply.status(200).send(
      StartCheckinRoundResponseSchema.parse({
        round: result.round,
        already_active: result.alreadyActive,
      }),
    );
  });
}
