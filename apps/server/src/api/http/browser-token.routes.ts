import type { FastifyInstance } from 'fastify';
import twilio from 'twilio';
import { z } from 'zod';
import { ConfigError } from '../../infra/errors.js';
import { requireApiKeyAuth } from '../auth.js';

const VoiceTokenRequestSchema = z
  .object({
    identity: z.string().min(1).max(64).optional(),
  })
  .optional();

export interface BrowserTokenRoutesOptions {
  readonly swarmApiKey: string;
  readonly twilioAccountSid: string | undefined;
  readonly twilioApiKey: string | undefined;
  readonly twilioApiSecret: string | undefined;
  readonly twilioTwimlAppSid: string | undefined;
  readonly deskAuthDisabled?: boolean;
}

export function registerBrowserTokenRoutes(
  app: FastifyInstance,
  options: BrowserTokenRoutesOptions,
): void {
  app.post('/v1/sandbox/voice-token', async (request, reply) => {
    if (options.deskAuthDisabled !== true) {
      requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    }

    const parsed = VoiceTokenRequestSchema.safeParse(request.body);
    const identity = parsed.success && parsed.data?.identity
      ? parsed.data.identity
      : 'sandbox-user';

    if (
      !options.twilioAccountSid ||
      !options.twilioApiKey ||
      !options.twilioApiSecret ||
      !options.twilioTwimlAppSid
    ) {
      throw new ConfigError(
        'Twilio Voice JS SDK requires TWILIO_ACCOUNT_SID, TWILIO_API_KEY, ' +
          'TWILIO_API_SECRET, and TWILIO_TWIML_APP_SID',
      );
    }

    const AccessToken = twilio.jwt.AccessToken;
    const VoiceGrant = AccessToken.VoiceGrant;

    const grant = new VoiceGrant({
      outgoingApplicationSid: options.twilioTwimlAppSid,
      incomingAllow: true,
    });

    const token = new AccessToken(
      options.twilioAccountSid,
      options.twilioApiKey,
      options.twilioApiSecret,
      { identity },
    );
    token.addGrant(grant);

    return reply.status(200).send({
      token: token.toJwt(),
      identity,
    });
  });
}
