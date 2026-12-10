import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { TwilioSignatureVerifier } from '../../infra/twilio/signature.js';
import { escapeXml } from '../../infra/twilio/twiml-builder.js';
import type {
  VerificationOutcome,
  VoiceLaunchService,
} from '../../modules/coordinator/voice-launch.js';
import { verifyTwilioSignatureOrThrow } from './twilio-signature-guard.js';

const VoiceLaunchParamsSchema = z.object({
  intentId: z.string().min(1),
});

const VoiceLaunchActionBodySchema = z.object({
  Digits: z.string().optional(),
  SpeechResult: z.string().optional(),
});

const VoiceLaunchStatusBodySchema = z.object({
  CallStatus: z.string().optional(),
  AnsweredBy: z.string().optional(),
});

const UNANSWERED_STATUSES = new Set([
  'no-answer',
  'busy',
  'failed',
  'canceled',
]);

export interface VoiceLaunchRoutesOptions {
  readonly publicBaseUrl: string;
  readonly signatureVerifier: TwilioSignatureVerifier;
  readonly voiceLaunchService: VoiceLaunchService;
}

function spokenPin(pin: string): string {
  return [...pin].join(' ');
}

function mapActionOutcome(body: z.infer<typeof VoiceLaunchActionBodySchema>): VerificationOutcome {
  if (body.Digits === '1') {
    return 'CONFIRMED_DTMF_1';
  }
  const speech = body.SpeechResult?.toLowerCase() ?? '';
  if (/\b(confirm|confirmed|yes|correct)\b/u.test(speech)) {
    return 'CONFIRMED_SPEECH';
  }
  return 'TIMEOUT';
}

export function registerVoiceLaunchRoutes(
  app: FastifyInstance,
  options: VoiceLaunchRoutesOptions,
): void {
  app.post('/twiml/voice-launch/:intentId', async (request, reply) => {
    verifyTwilioSignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const { intentId } = VoiceLaunchParamsSchema.parse(request.params);
    const actionUrl =
      `${options.publicBaseUrl}/v1/webhooks/twilio/voice-launch/` +
      encodeURIComponent(intentId);
    const twiml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Response>' +
      `<Gather input="dtmf speech" numDigits="1" speechTimeout="auto" ` +
      `action="${escapeXml(actionUrl)}" method="POST">` +
      '<Say>Say confirm, or press 1, to verify this call swarm launch.</Say>' +
      '</Gather>' +
      '<Say>No confirmation received. Please launch from the Control Room.</Say>' +
      '<Hangup/></Response>';
    return reply.status(200).type('application/xml').send(twiml);
  });

  app.post('/v1/webhooks/twilio/voice-launch/:intentId', async (request, reply) => {
    const params = verifyTwilioSignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const { intentId } = VoiceLaunchParamsSchema.parse(request.params);
    const body = VoiceLaunchActionBodySchema.parse(params);
    const result = await options.voiceLaunchService.handleVerificationOutcome({
      intentId,
      outcome: mapActionOutcome(body),
    });
    const message =
      result.launched && result.pin !== undefined
        ? `Your campaign PIN is ${spokenPin(result.pin)}. ` +
          'Targets are being dialed. Goodbye.'
        : 'Verification was not confirmed. Please launch from the Control Room. Goodbye.';
    const twiml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      `<Response><Say>${escapeXml(message)}</Say><Hangup/></Response>`;
    return reply.status(200).type('application/xml').send(twiml);
  });

  app.post(
    '/v1/webhooks/twilio/voice-launch-status/:intentId',
    async (request, reply) => {
      const params = verifyTwilioSignatureOrThrow(
        request,
        options.publicBaseUrl,
        options.signatureVerifier,
      );
      const { intentId } = VoiceLaunchParamsSchema.parse(request.params);
      const body = VoiceLaunchStatusBodySchema.parse(params);
      let outcome: VerificationOutcome | null = null;
      if (body.CallStatus !== undefined && UNANSWERED_STATUSES.has(body.CallStatus)) {
        outcome = 'NO_ANSWER';
      } else if (body.AnsweredBy?.startsWith('machine') === true) {
        outcome = 'VOICEMAIL';
      }
      if (outcome !== null) {
        await options.voiceLaunchService.handleVerificationOutcome({
          intentId,
          outcome,
        });
      }
      return reply.status(200).send({ ok: true });
    },
  );
}
