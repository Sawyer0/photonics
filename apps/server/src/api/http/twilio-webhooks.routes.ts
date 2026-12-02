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

const EmptyTwiml = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

const TwilioBodySchema = z.record(z.string(), z.unknown());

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
  readonly conversationRelayWsUrl?: string;
}

function extractContext(request: FastifyRequest, params: Record<string, string>) {
  const parsedQuery = WebhookQuerySchema.safeParse(request.query);
  const query = parsedQuery.success ? parsedQuery.data : {};
  const attemptRaw = query.attemptCount ?? query.attempt_count ?? params.attemptCount;
  const parsedAttempt = attemptRaw !== undefined ? Number(attemptRaw) : NaN;
  const attemptCount = Number.isFinite(parsedAttempt) ? parsedAttempt : 1;
  const expiresAtIso = query.expiresAtIso ?? params.expiresAtIso ?? '';
  return {
    campaignId: query.campaignId ?? query.campaign_id ?? params.campaignId ?? '',
    targetCallId: query.targetCallId ?? query.target_call_id ?? params.targetCallId ?? '',
    conferenceName: query.conferenceName ?? params.conferenceName,
    attemptCount,
    expiresAtIso,
  };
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
    const result = await options.inboundRouter.routeInboundCall({
      fromNumber: params.From ?? '',
      toNumber: params.To ?? '',
    });
    return reply.status(200).type('application/xml').send(result.twiml);
  });

  app.post('/v1/webhooks/twilio/status', async (request, reply) => {
    const params = verifySignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const result = await options.webhookIngestor.ingestVoiceStatus(
      params,
      extractContext(request, params),
    );
    return reply.status(200).send({ accepted: result.accepted, duplicate: result.duplicate });
  });

  app.post('/v1/webhooks/twilio/amd', async (request, reply) => {
    const params = verifySignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const ctx = extractContext(request, params);
    const result = await options.webhookIngestor.ingestVoiceStatus(params, ctx);
    if (params.AnsweredBy === 'human' && ctx.targetCallId.length > 0) {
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
    const ctx = extractContext(request, params);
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
    const ctx = extractContext(request, params);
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

  app.post('/v1/webhooks/twilio/sms', async (request, reply) => {
    const params = verifySignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    await options.inboundRouter.routeInboundSms(params);
    return reply.status(200).type('application/xml').send(EmptyTwiml);
  });
}
