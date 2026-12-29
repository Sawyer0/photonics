import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ActiveCheckinRoundResponseSchema,
  EndRoundCallResponseSchema,
  RelayToCallsRequestSchema,
  RelayToCallsResponseSchema,
  StartCheckinRoundRequestSchema,
  StartCheckinRoundResponseSchema,
} from '@swarm-voice/contracts';
import type { DbClient } from '../../infra/db/client.js';
import type { CheckpointRepo } from '../../infra/db/repositories/checkpoint.repo.js';
import { InvalidTransitionError } from '../../infra/errors.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import type { ActorRegistry } from '../../modules/call-actor/actor-registry.js';
import type { SwarmCoordinator } from '../../modules/coordinator/swarm-coordinator.js';
import type { CheckinRoundService } from '../../modules/dispatcher-desk/checkin-round.service.js';
import { requireApiKeyAuth } from '../auth.js';

const EndRoundCallParamsSchema = z.object({ targetCallId: z.string().min(1) });

export interface DeskRoundsRoutesOptions {
  readonly roundService: CheckinRoundService;
  readonly db?: DbClient;
  readonly checkpointRepo?: CheckpointRepo;
  readonly coordinator?: SwarmCoordinator;
  readonly twilioGateway?: TwilioGateway;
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

  app.post('/v1/desk/rounds/calls/:targetCallId/end', async (request, reply) => {
    requireDeskAuth(request.headers.authorization);
    const { targetCallId } = EndRoundCallParamsSchema.parse(request.params);
    if (
      options.db === undefined ||
      options.checkpointRepo === undefined ||
      options.coordinator === undefined
    ) {
      throw new InvalidTransitionError('End-call service is not configured');
    }
    const checkpointRepo = options.checkpointRepo;
    const row = await options.db.transaction((tx) =>
      checkpointRepo.findById(tx, targetCallId),
    );
    if (row === null) {
      throw new InvalidTransitionError('Call not found', { target_call_id: targetCallId });
    }

    const actor = options.actorRegistry?.getByCallId(targetCallId);
    if (actor !== undefined) {
      actor.close();
    }

    if (
      row.twilio_call_sid !== null &&
      row.twilio_call_sid.length > 0 &&
      !row.twilio_call_sid.startsWith('sim_') &&
      options.twilioGateway !== undefined
    ) {
      try {
        await options.twilioGateway.redirectCall({
          callSid: row.twilio_call_sid,
          twiml: '<Response><Hangup/></Response>',
        });
      } catch {
        await options.twilioGateway.cancelCall(row.twilio_call_sid).catch(() => undefined);
      }
    }

    await options.db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE scheduled_timers
         SET status = 'CANCELLED', claimed_at = NULL, claim_token = NULL, claim_expires_at = NULL
         WHERE target_call_id = $1 AND status IN ('PENDING', 'CLAIMED')`,
        [targetCallId],
      );
    });

    await options.coordinator.updateCallCheckpointStatus(
      row.campaign_id,
      targetCallId,
      'ABORTED',
      row.twilio_call_sid ?? undefined,
    );

    return reply.status(200).send(
      EndRoundCallResponseSchema.parse({
        target_call_id: targetCallId,
        ended: true,
        status: 'ABORTED',
      }),
    );
  });
}
