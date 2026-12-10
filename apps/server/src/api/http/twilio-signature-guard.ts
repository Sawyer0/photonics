import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AuthError } from '../../infra/errors.js';
import type { TwilioSignatureVerifier } from '../../infra/twilio/signature.js';

const TwilioBodySchema = z.record(z.string(), z.unknown());

export function extractTwilioStringParams(
  body: unknown,
): Record<string, string> {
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

/**
 * Validates the Twilio signature against the exact public URL before any
 * routing, campaign disclosure, or actor creation.
 */
export function verifyTwilioSignatureOrThrow(
  request: FastifyRequest,
  publicBaseUrl: string,
  verifier: TwilioSignatureVerifier,
): Record<string, string> {
  const rawSig = request.headers['x-twilio-signature'];
  const signature = typeof rawSig === 'string' ? rawSig : undefined;
  const params = extractTwilioStringParams(request.body);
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
