import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { TwilioSignatureVerifier } from '../../infra/twilio/signature.js';
import type { HitlEscalatorService } from '../../modules/hitl-escalator/hitl-escalator.service.js';
import { verifyTwilioSignatureOrThrow } from './twilio-signature-guard.js';

export interface WhisperRoutesOptions {
  readonly publicBaseUrl: string;
  readonly signatureVerifier: TwilioSignatureVerifier;
  readonly hitlEscalator?: HitlEscalatorService;
}

const EmptyTwiml = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

const WhisperParamsSchema = z.object({
  escalationId: z.string().min(1),
});

const WhisperDigitsSchema = z.object({
  Digits: z.string().optional(),
});

function escapeXmlText(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&apos;');
}

/** Broker whisper prompt and accept/decline routes for conference transfer. */
export function registerWhisperRoutes(
  app: FastifyInstance,
  options: WhisperRoutesOptions,
): void {
  app.post('/twiml/whisper/:escalationId', async (request, reply) => {
    verifyTwilioSignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const { escalationId } = WhisperParamsSchema.parse(request.params);
    const payload = await options.hitlEscalator?.getWhisperPayload(escalationId);
    if (payload === undefined) {
      return reply.status(404).type('application/xml').send(EmptyTwiml);
    }
    const load =
      payload.loadId !== undefined ? `Load ${payload.loadId}` : 'a freight load';
    const say =
      `${escapeXmlText(load)}, driver ${escapeXmlText(payload.driverName)}, ` +
      `RED alert: ${escapeXmlText(payload.reason)}. Press 1 to connect.`;
    const base = options.publicBaseUrl.replace(/\/+$/u, '');
    const action = `${base}/twiml/whisper/${encodeURIComponent(escalationId)}/accept`;
    const twiml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      `<Response><Say>${say}</Say>` +
      `<Gather numDigits="1" action="${escapeXmlText(action)}" method="POST"/></Response>`;
    return reply.status(200).type('application/xml').send(twiml);
  });

  app.post('/twiml/whisper/:escalationId/accept', async (request, reply) => {
    verifyTwilioSignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const { escalationId } = WhisperParamsSchema.parse(request.params);
    const digits = WhisperDigitsSchema.parse(request.body ?? {});
    if (digits.Digits === '1' && options.hitlEscalator !== undefined) {
      const conferenceName = await options.hitlEscalator.acceptWhisper(escalationId);
      if (conferenceName !== undefined) {
        const twiml =
          '<?xml version="1.0" encoding="UTF-8"?>' +
          '<Response><Dial>' +
          `<Conference endConferenceOnExit="true">${escapeXmlText(conferenceName)}` +
          '</Conference></Dial></Response>';
        return reply.status(200).type('application/xml').send(twiml);
      }
    }
    if (options.hitlEscalator !== undefined) {
      await options.hitlEscalator.declineWhisper(escalationId);
    }
    const twiml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Response><Say>No dispatcher connected. The driver has been notified. ' +
      'Goodbye.</Say><Hangup/></Response>';
    return reply.status(200).type('application/xml').send(twiml);
  });
}
