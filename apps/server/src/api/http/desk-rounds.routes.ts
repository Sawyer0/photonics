import type { FastifyInstance } from 'fastify';
import {
  ActiveCheckinRoundResponseSchema,
  RelayToCallsRequestSchema,
  RelayToCallsResponseSchema,
  StartCheckinRoundRequestSchema,
  StartCheckinRoundResponseSchema,
} from '@swarm-voice/contracts';
import type { ActorRegistry } from '../../modules/call-actor/actor-registry.js';
import type { CheckinRoundService } from '../../modules/dispatcher-desk/checkin-round.service.js';
import { requireApiKeyAuth } from '../auth.js';

export interface DeskRoundsRoutesOptions {
  readonly roundService: CheckinRoundService;
  readonly actorRegistry?: ActorRegistry;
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

  app.post('/v1/desk/rounds/relay', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const body = RelayToCallsRequestSchema.parse(request.body);
    const relayedCallIds: string[] = [];
    const skippedCallIds: string[] = [];

    await Promise.all(
      body.target_call_ids.map(async (targetCallId) => {
        const actor = options.actorRegistry?.getByCallId(targetCallId);
        if (actor?.relayDispatcherMessage === undefined) {
          skippedCallIds.push(targetCallId);
          return;
        }
        try {
          const ok = await actor.relayDispatcherMessage(body.message);
          if (ok) {
            relayedCallIds.push(targetCallId);
          } else {
            skippedCallIds.push(targetCallId);
          }
        } catch (err: unknown) {
          request.log.warn({ err, target_call_id: targetCallId }, 'desk_relay_failed');
          skippedCallIds.push(targetCallId);
        }
      }),
    );

    request.log.info(
      { relayed_count: relayedCallIds.length, skipped_count: skippedCallIds.length },
      'desk_relay_completed',
    );

    return reply.status(200).send(
      RelayToCallsResponseSchema.parse({
        relayed_call_ids: relayedCallIds,
        skipped_call_ids: skippedCallIds,
      }),
    );
  });
}
