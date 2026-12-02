import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AuthError } from '../../infra/errors.js';
import type { TwilioSignatureVerifier } from '../../infra/twilio/signature.js';
import type { InboundRouter } from '../../modules/channel-router/inbound-router.js';
import type { WebhookIngestor } from '../../modules/channel-router/webhook-ingestor.js';

const EmptyTwiml = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

const TwilioBodySchema = z.record(z.string(), z.unknown());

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
}

function extractContext(request: FastifyRequest, params: Record<string, string>) {
  const query = (request.query ?? {}) as Record<string, string | undefined>;
  const attemptRaw = query.attemptCount ?? query.attempt_count ?? params.attemptCount;
  const attemptCount = attemptRaw !== undefined && Number.isFinite(Number(attemptRaw)) ? Number(attemptRaw) : 1;
  return {
    campaignId: query.campaignId ?? query.campaign_id ?? params.campaignId ?? '',
    targetCallId: query.targetCallId ?? query.target_call_id ?? params.targetCallId ?? '',
    attemptCount,
    expiresAtIso: query.expiresAtIso ?? params.expiresAtIso ?? new Date(0).toISOString(),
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
    const result = await options.webhookIngestor.ingestVoiceStatus(
      params,
      extractContext(request, params),
    );
    return reply.status(200).send({ accepted: result.accepted, duplicate: result.duplicate });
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
