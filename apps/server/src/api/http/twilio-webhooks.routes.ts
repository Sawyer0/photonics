import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AuthError } from '../../infra/errors.js';
import type { TwilioSignatureVerifier } from '../../infra/twilio/signature.js';
import {
  buildBusinessConferenceTwiml,
  buildConversationRelayTwiml,
} from '../../infra/twilio/twiml-builder.js';
import type { ActorRegistry } from '../../modules/call-actor/actor-registry.js';
import type { InboundRouter } from '../../modules/channel-router/inbound-router.js';
import type { WebhookIngestor } from '../../modules/channel-router/webhook-ingestor.js';
import type { HitlEscalatorService } from '../../modules/hitl-escalator/hitl-escalator.service.js';
import type { Logger } from '../../infra/logger.js';
import type { SwarmCoordinator } from '../../modules/coordinator/swarm-coordinator.js';
import { buildTerminalCallSummary } from '../../modules/channel-router/terminal-call-summary.js';

const EmptyTwiml = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

const TwilioBodySchema = z.record(z.string(), z.unknown());

const InboundVoiceBodySchema = z.object({
  From: z.string().trim().min(1),
  To: z.string().trim().min(1),
  CallSid: z.string().trim().min(1).optional(),
  StirVerstat: z.string().trim().min(1).optional(),
});

const VoiceStatusBodySchema = z.object({
  CallSid: z.string().trim().min(1),
  CallStatus: z.string().trim().min(1),
  AnsweredBy: z.string().trim().min(1).optional(),
  SequenceNumber: z.string().trim().min(1).optional(),
});

const InboundSmsBodySchema = z.object({
  From: z.string().trim().min(1),
  To: z.string().trim().min(1),
  Body: z.string(),
  MessageSid: z.string().trim().min(1).optional(),
});

const StatusContextSchema = z.object({
  campaignId: z.string().trim().min(1),
  targetCallId: z.string().trim().min(1),
  conferenceName: z.string().trim().min(1).optional(),
  attemptCount: z.coerce.number().int().positive(),
  expiresAtIso: z
    .string()
    .trim()
    .min(1)
    .refine((value) => !Number.isNaN(Date.parse(value)), 'Invalid expiration timestamp'),
});

const ConferenceContextSchema = z.object({
  campaignId: z.string().trim().min(1),
  targetCallId: z.string().trim().min(1),
  conferenceName: z.string().trim().min(1).optional(),
});

const WebhookQuerySchema = z.object({
  campaignId: z.string().optional(),
  campaign_id: z.string().optional(),
  targetCallId: z.string().optional(),
  target_call_id: z.string().optional(),
  conferenceName: z.string().optional(),
  attemptCount: z.string().optional(),
  attempt_count: z.string().optional(),
  expiresAtIso: z.string().optional(),
});

const HitlParamsSchema = z.object({
  campaignId: z.string().min(1),
});

const TerminalParamsSchema = z.object({
  campaignId: z.string().min(1),
});

function escapeXmlText(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&apos;');
}

function extractStringParams(body: unknown): Record<string, string> {
  const parsed = TwilioBodySchema.safeParse(body);
  if (!parsed.success) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed.data)) {
    if (typeof value === 'string') {
      result[key] = value;
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      result[key] = String(value);
    }
  }
  return result;
}

function verifySignatureOrThrow(
  request: FastifyRequest,
  publicBaseUrl: string,
  verifier: TwilioSignatureVerifier,
): Record<string, string> {
  const rawSig = request.headers['x-twilio-signature'];
  const signature = typeof rawSig === 'string' ? rawSig : undefined;
  const params = extractStringParams(request.body);
  const valid = verifier.verify({
    publicBaseUrl,
    requestUrl: request.url,
    params,
    signature,
  });
  if (!valid) {
    throw new AuthError('Invalid X-Twilio-Signature');
  }
  return params;
}

export interface TwilioWebhookRoutesOptions {
  readonly publicBaseUrl: string;
  readonly signatureVerifier: TwilioSignatureVerifier;
  readonly webhookIngestor: WebhookIngestor;
  readonly inboundRouter: InboundRouter;
  readonly actorRegistry?: ActorRegistry;
  readonly hitlEscalator?: HitlEscalatorService;
  readonly coordinator?: SwarmCoordinator;
  readonly logger: Logger;
  readonly conversationRelayWsUrl?: string;
}

/**
 * Extracts raw status/AMD context from query and body parameters and validates
 * it with `StatusContextSchema`. Missing or malformed `campaignId`, `targetCallId`,
 * `attemptCount`, or `expiresAtIso` throws `ZodError` (mapped to HTTP 400)
 * without substituting default values.
 */
function parseStatusContext(
  request: FastifyRequest,
  params: Record<string, string>,
): z.infer<typeof StatusContextSchema> {
  const query = WebhookQuerySchema.parse(request.query);
  return StatusContextSchema.parse({
    campaignId: query.campaignId ?? query.campaign_id ?? params.campaignId,
    targetCallId: query.targetCallId ?? query.target_call_id ?? params.targetCallId,
    conferenceName: query.conferenceName ?? params.conferenceName,
    attemptCount: query.attemptCount ?? query.attempt_count ?? params.attemptCount,
    expiresAtIso: query.expiresAtIso ?? params.expiresAtIso,
  });
}

function parseConferenceContext(
  request: FastifyRequest,
  params: Record<string, string>,
): z.infer<typeof ConferenceContextSchema> {
  const query = WebhookQuerySchema.parse(request.query);
  return ConferenceContextSchema.parse({
    campaignId: query.campaignId ?? query.campaign_id ?? params.campaignId,
    targetCallId: query.targetCallId ?? query.target_call_id ?? params.targetCallId,
    conferenceName: query.conferenceName ?? params.conferenceName,
  });
}

export function registerTwilioWebhookRoutes(
  app: FastifyInstance,
  options: TwilioWebhookRoutesOptions,
): void {
  app.post('/v1/webhooks/twilio/voice', async (request, reply) => {
    const params = verifySignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const voiceBody = InboundVoiceBodySchema.parse(params);
    if (voiceBody.StirVerstat !== undefined) {
      options.logger.info(
        {
          event: 'inbound_voice_attestation',
          stir_verstat: voiceBody.StirVerstat,
          twilio_call_sid: voiceBody.CallSid,
        },
        'Inbound voice STIR/SHAKEN attestation recorded',
      );
    }
    const result = await options.inboundRouter.routeInboundCall({
      fromNumber: voiceBody.From,
      toNumber: voiceBody.To,
    });
    return reply.status(200).type('application/xml').send(result.twiml);
  });

  app.post('/v1/webhooks/twilio/status', async (request, reply) => {
    const params = verifySignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    VoiceStatusBodySchema.parse(params);
    const ctx = parseStatusContext(request, params);
    const result = await options.webhookIngestor.ingestVoiceStatus(params, ctx);
    return reply.status(200).send({ accepted: result.accepted, duplicate: result.duplicate });
  });

  app.post('/v1/webhooks/twilio/amd', async (request, reply) => {
    const params = verifySignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const amdBody = VoiceStatusBodySchema.parse(params);
    const ctx = parseStatusContext(request, params);
    const result = await options.webhookIngestor.ingestVoiceStatus(params, ctx);
    if (amdBody.AnsweredBy === 'human') {
      options.actorRegistry?.getByCallId(ctx.targetCallId)?.onAmdHumanDetected();
    }
    return reply.status(200).send({ accepted: result.accepted, duplicate: result.duplicate });
  });

  app.post('/v1/webhooks/twilio/conference', async (request, reply) => {
    const params = verifySignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const ctx = parseConferenceContext(request, params);
    const conferenceName = ctx.conferenceName ?? `${ctx.campaignId}:${ctx.targetCallId}`;
    return reply
      .status(200)
      .type('application/xml')
      .send(buildBusinessConferenceTwiml(conferenceName));
  });

  app.post('/v1/webhooks/twilio/ai-participant', async (request, reply) => {
    const params = verifySignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const ctx = parseConferenceContext(request, params);
    const wsUrl =
      options.conversationRelayWsUrl ??
      `${options.publicBaseUrl.replace(/^http/, 'ws')}/v1/ws/conversation-relay`;
    const twiml = buildConversationRelayTwiml({
      wsUrl,
      targetCallId: ctx.targetCallId,
      campaignId: ctx.campaignId,
    });
    return reply.status(200).type('application/xml').send(twiml);
  });

  app.post('/twiml/hitl/:campaignId', async (request, reply) => {
    verifySignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const parsedParams = HitlParamsSchema.parse(request.params);
    if (options.hitlEscalator !== undefined) {
      await options.hitlEscalator.handleUserAnswered(parsedParams.campaignId, {});
    }
    return reply.status(200).type('application/xml').send(EmptyTwiml);
  });

  app.post('/twiml/terminal/:campaignId', async (request, reply) => {
    verifySignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const { campaignId } = TerminalParamsSchema.parse(request.params);
    let summary = 'Your campaign finished. Details are in the Control Room.';
    if (options.coordinator !== undefined) {
      try {
        const blackboard = await options.coordinator.getBlackboard(campaignId);
        const spec = await options.coordinator.getCampaignSpec(campaignId);
        const nearMisses = await options.coordinator.listNearMisses(campaignId);
        const replayed = await options.coordinator.replayCampaign(campaignId);
        summary = buildTerminalCallSummary({
          status: blackboard.status,
          fanInMode: spec.fan_in_mode,
          bestCandidateName:
            blackboard.best_candidate?.target_name ?? null,
          confirmationRef: replayed.winner_call_id,
          nearMisses,
        });
      } catch {
        summary = 'Your campaign finished. Details are in the Control Room.';
      }
    }
    const twiml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      `<Response><Say>${escapeXmlText(summary)}</Say><Hangup/></Response>`;
    return reply.status(200).type('application/xml').send(twiml);
  });

  app.post('/v1/webhooks/twilio/sms', async (request, reply) => {
    const params = verifySignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    InboundSmsBodySchema.parse(params);
    await options.inboundRouter.routeInboundSms(params);
    return reply.status(200).type('application/xml').send(EmptyTwiml);
  });
}
