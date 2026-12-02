import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AuthError } from '../../infra/errors.js';
import type { TwilioSignatureVerifier } from '../../infra/twilio/signature.js';
import {
  twilioVoiceStatusSchema,
  type WebhookIngestor,
} from '../../modules/channel-router/webhook-ingestor.js';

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
}

export function registerTwilioWebhookRoutes(
  app: FastifyInstance,
  options: TwilioWebhookRoutesOptions,
): void {
  app.post('/v1/webhooks/twilio/voice', async (request, reply) => {
    verifySignatureOrThrow(request, options.publicBaseUrl, options.signatureVerifier);
    return reply.status(200).type('application/xml').send(EmptyTwiml);
  });

  app.post('/v1/webhooks/twilio/status', async (request, reply) => {
    const params = verifySignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    twilioVoiceStatusSchema.parse(params);
    return reply.status(200).send({ accepted: true });
  });

  app.post('/v1/webhooks/twilio/amd', async (request, reply) => {
    const params = verifySignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    twilioVoiceStatusSchema.parse(params);
    return reply.status(200).send({ accepted: true });
  });

  app.post('/v1/webhooks/twilio/sms', async (request, reply) => {
    verifySignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    return reply.status(200).type('application/xml').send(EmptyTwiml);
  });
}
