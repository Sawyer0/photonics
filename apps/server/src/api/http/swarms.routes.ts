import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  ApproveCandidateRequestSchema,
  ApproveNearMissRequestSchema,
  ApproveNearMissResponseSchema,
  CreateSwarmRequestSchema,
  InjectFactsRequestSchema,
} from '@swarm-voice/contracts';
import { z } from 'zod';
import type { DbClient } from '../../infra/db/client.js';
import { CheckpointRepo } from '../../infra/db/repositories/checkpoint.repo.js';
import { HitlRepo } from '../../infra/db/repositories/hitl.repo.js';
import {
  OWNER_USER_KEY,
  type UserEndpointRepo,
} from '../../infra/db/repositories/user-endpoint.repo.js';
import type { HitlEscalatorService } from '../../modules/hitl-escalator/hitl-escalator.service.js';
import {
  CampaignNotFoundError,
  PolicyViolationError,
} from '../../infra/errors.js';
import {
  campaignPinDigest,
  generateCampaignPin,
} from '../../infra/security/campaign-pin.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import type { SwarmCoordinator } from '../../modules/coordinator/swarm-coordinator.js';
import type { GoalCompilerService } from '../../modules/goal-compiler/goal-compiler.service.js';
import type { PolicyGateService } from '../../modules/policy-gate/policy-gate.service.js';
import { requireApiKeyAuth, type WsTicketStore } from '../auth.js';

const SwarmIdParamsSchema = z.object({
  id: z.string().min(1),
});

const TakeoverParamsSchema = z.object({
  id: z.string().min(1),
  callId: z.string().min(1),
});

const TakeoverBodySchema = z
  .object({
    user_endpoint: z.string().min(1).optional(),
    conference_sid: z.string().min(1).optional(),
    ai_participant_call_sid: z.string().min(1).optional(),
  })
  .optional();

const CancelBodySchema = z
  .object({
    reason: z.string().min(1).optional(),
  })
  .optional();

function requireIdempotencyKey(header: string | string[] | undefined): string {
  if (typeof header !== 'string') {
    throw new PolicyViolationError('Missing or invalid Idempotency-Key header');
  }
  const trimmed = header.trim();
  if (trimmed.length === 0) {
    throw new PolicyViolationError('Missing or invalid Idempotency-Key header');
  }
  return trimmed;
}

export interface SwarmsRoutesOptions {
  readonly swarmApiKey: string;
  readonly db: DbClient;
  readonly coordinator: SwarmCoordinator;
  readonly goalCompiler: GoalCompilerService;
  readonly policyGate: PolicyGateService;
  readonly wsTicketStore: WsTicketStore;
  readonly twilioGateway: TwilioGateway;
  readonly twilioFromNumber: string | undefined;
  readonly publicBaseUrl: string;
  readonly userEndpointRepo: UserEndpointRepo;
  readonly hitlEscalator?: HitlEscalatorService;
}

export function registerSwarmsRoutes(
  app: FastifyInstance,
  options: SwarmsRoutesOptions,
): void {
  app.post('/v1/swarms', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key']);
    const parsed = CreateSwarmRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new PolicyViolationError('Invalid CreateSwarmRequest payload', {
        issues: parsed.error.issues,
      });
    }
    const campaignId = `cmp_${randomUUID()}`;
    const ownerEndpoint = await options.db.transaction((tx) =>
      options.userEndpointRepo.findPrimaryByUserKey(tx, OWNER_USER_KEY),
    );
    const pin =
      ownerEndpoint !== null ? generateCampaignPin() : undefined;
    const pinHash =
      pin !== undefined ? campaignPinDigest(campaignId, pin) : undefined;
    const spec = await options.goalCompiler.compile({
      campaign_id: campaignId,
      plugin_id: parsed.data.plugin_id,
      raw_goal: parsed.data.goal,
      targets: parsed.data.targets,
      ...(parsed.data.verified_user_facts !== undefined
        ? { verified_user_facts: parsed.data.verified_user_facts }
        : {}),
      ...(parsed.data.hitl_policy !== undefined
        ? { hitl_policy: parsed.data.hitl_policy }
        : {}),
      ...(parsed.data.max_concurrency !== undefined
        ? { max_concurrency: parsed.data.max_concurrency }
        : {}),
      ...(parsed.data.stt_hints !== undefined
        ? { stt_hints: parsed.data.stt_hints }
        : {}),
      ...(parsed.data.fan_in_mode !== undefined
        ? { fan_in_mode: parsed.data.fan_in_mode }
        : {}),
      ...(parsed.data.commit_authority !== undefined
        ? { commit_authority: parsed.data.commit_authority }
        : {}),
      ...(parsed.data.fan_in_barrier_sec !== undefined
        ? { fan_in_barrier_sec: parsed.data.fan_in_barrier_sec }
        : {}),
    });
    await options.db.transaction(async (tx) => {
      await options.policyGate.validateCampaign(tx, spec);
    });
    const blackboard = await options.coordinator.createCampaign(
      spec,
      idempotencyKey,
      parsed.data,
      pinHash,
    );
    const persistedSpec =
      blackboard.campaign_id === campaignId
        ? spec
        : await options.coordinator.getCampaignSpec(blackboard.campaign_id);
    return reply.status(201).send({
      campaign_id: blackboard.campaign_id,
      status: blackboard.status,
      spec: persistedSpec,
      ...(pin !== undefined && blackboard.campaign_id === campaignId
        ? { pin }
        : {}),
    });
  });

  app.get('/v1/swarms', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const swarms = await options.coordinator.listRecentCampaigns(20);
    return reply.status(200).send({ swarms: [...swarms] });
  });

  app.get('/v1/swarms/:id', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const { id } = SwarmIdParamsSchema.parse(request.params);
    const blackboard = await options.coordinator.getBlackboard(id);
    const spec = await options.coordinator.getCampaignSpec(id);
    const calls = await options.coordinator.listCallCheckpoints(id);
    const events = await options.coordinator.listCampaignEvents(id);
    const nearMisses = await options.coordinator.listNearMisses(id);
    const hitlEscalations = await new HitlRepo().listOpenByCampaign(options.db, id);
    return reply.status(200).send({
      blackboard,
      spec,
      calls,
      near_misses: [...nearMisses],
      events: [...events].reverse(),
      hitl_escalations: hitlEscalations,
    });
  });

  app.post('/v1/swarms/:id/ws-ticket', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const { id } = SwarmIdParamsSchema.parse(request.params);
    await options.coordinator.getBlackboard(id);
    const issued = options.wsTicketStore.issue(id);
    return reply.status(200).send({
      ticket: issued.ticket,
      expires_at: issued.expiresAt,
    });
  });

  app.post('/v1/swarms/:id/facts', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key']);
    const { id } = SwarmIdParamsSchema.parse(request.params);
    const parsed = InjectFactsRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new PolicyViolationError('Invalid InjectFactsRequest payload', {
        issues: parsed.error.issues,
      });
    }
    const openEscalations = await new HitlRepo().listOpenByCampaign(options.db, id);
    if (openEscalations.length > 0 && options.hitlEscalator !== undefined) {
      // An operator answering a HITL prompt must resolve the escalation and
      // resume the waiting call, not only merge the facts.
      await options.hitlEscalator.handleUserAnswered(id, parsed.data.facts);
    } else {
      await options.coordinator.applyVerifiedUserFacts(
        id,
        parsed.data.facts,
        idempotencyKey,
      );
    }
    const blackboard = await options.coordinator.getBlackboard(id);    return reply.status(200).send({
      campaign_id: blackboard.campaign_id,
      blackboard_version: blackboard.blackboard_version,
      verified_user_facts: blackboard.verified_user_facts,
    });
  });

  app.post('/v1/swarms/:id/approval', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key']);
    const { id } = SwarmIdParamsSchema.parse(request.params);
    const parsed = ApproveCandidateRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new PolicyViolationError('Invalid ApproveCandidateRequest payload', {
        issues: parsed.error.issues,
      });
    }
    const blackboard = await options.coordinator.approveCandidate(
      id,
      parsed.data.target_call_id,
      idempotencyKey,
    );
    return reply.status(200).send(blackboard);
  });

  app.post('/v1/swarms/:id/calls/:callId/takeover', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key']);
    const { id, callId } = TakeoverParamsSchema.parse(request.params);
    const body = TakeoverBodySchema.parse(request.body);
    const result = await options.coordinator.executeIdempotentAction(
      {
        campaignId: id,
        commandType: 'TAKEOVER_CALL',
        idempotencyKey,
        input: { campaignId: id, callId, body: body ?? null },
      },
      async () => {
        const replayed = await options.coordinator.replayCampaign(id);
        const call =
          replayed.calls.get(callId) ??
          replayed.spec.targets.find((target) => target.id === callId);
        if (!call) {
          throw new CampaignNotFoundError(id);
        }
        const registeredEndpoint = await options.db.transaction((tx) =>
          options.userEndpointRepo.findPrimaryByUserKey(tx, OWNER_USER_KEY),
        );
        const userEndpoint = body?.user_endpoint ?? registeredEndpoint?.address;
        if (!userEndpoint) {
          throw new PolicyViolationError(
            'No user_endpoint or registered owner endpoint available',
          );
        }
        const checkpoint = await new CheckpointRepo().findById(options.db, callId);
        const conferenceName = checkpoint?.conference_name ?? `${id}:${callId}`;
        const bridged = await options.twilioGateway.bridgeUserTakeover({
          conferenceName,
          userEndpoint,
          from: options.twilioFromNumber ?? '',
          statusCallbackUrl: `${options.publicBaseUrl}/v1/webhooks/twilio/status`,
        });
        const aiCallSid = body?.ai_participant_call_sid;
        if (typeof aiCallSid === 'string' && aiCallSid.length > 0) {
          await options.twilioGateway.disconnectParticipant({
            conferenceSid: body?.conference_sid ?? conferenceName,
            callSid: aiCallSid,
          });
        }
        return {
          campaign_id: id,
          target_call_id: callId,
          conference_name: conferenceName,
          user_participant_call_sid: bridged.callSid,
        };
      },
    );
    return reply.status(200).send(result);
  });

  app.post('/v1/swarms/:id/near-miss-approval', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key']);
    const { id } = SwarmIdParamsSchema.parse(request.params);
    const parsed = ApproveNearMissRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new PolicyViolationError('Invalid ApproveNearMissRequest payload', {
        issues: parsed.error.issues,
      });
    }
    const blackboard = await options.coordinator.approveNearMiss(
      id,
      parsed.data.target_call_id,
      parsed.data.constraint_field,
      idempotencyKey,
    );
    const response = ApproveNearMissResponseSchema.parse({
      campaign_id: blackboard.campaign_id,
      status: blackboard.status,
      blackboard_version: blackboard.blackboard_version,
    });
    return reply.status(200).send(response);
  });

  app.post('/v1/swarms/:id/cancel', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key']);
    const { id } = SwarmIdParamsSchema.parse(request.params);
    const body = CancelBodySchema.parse(request.body);
    const blackboard = await options.coordinator.cancelCampaign(
      id,
      body?.reason ?? 'Cancelled by developer API',
      idempotencyKey,
    );
    return reply.status(200).send({
      campaign_id: blackboard.campaign_id,
      status: blackboard.status,
    });
  });
}
