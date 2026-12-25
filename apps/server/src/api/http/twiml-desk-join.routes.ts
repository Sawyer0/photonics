import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { TwilioSignatureVerifier } from '../../infra/twilio/signature.js';
import { buildDeskJoinConferenceTwiml, buildSayTwiml } from '../../infra/twilio/twiml-builder.js';
import type { DeskJoinService } from '../../modules/dispatcher-desk/desk-join.service.js';
import { verifyTwilioSignatureOrThrow } from './twilio-signature-guard.js';

export interface TwimlDeskJoinRoutesOptions {
  readonly publicBaseUrl: string;
  readonly signatureVerifier: TwilioSignatureVerifier;
  readonly deskJoinService: DeskJoinService;
}

const DeskJoinBodySchema = z.object({
  queueItemId: z.string().min(1),
  From: z.string().min(1),
});

export function registerTwimlDeskJoinRoutes(
  app: FastifyInstance,
  options: TwimlDeskJoinRoutesOptions,
): void {
  app.post('/twiml/desk-join', async (request, reply) => {
    const params = verifyTwilioSignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const body = DeskJoinBodySchema.parse(params);
    const plan = await options.deskJoinService.resolveJoinTwiml({
      itemId: body.queueItemId,
      from: body.From,
    });
    const twiml =
      plan.kind === 'JOIN'
        ? buildDeskJoinConferenceTwiml(plan.conferenceName)
        : buildSayTwiml(plan.spoken);
    return reply.status(200).type('application/xml').send(twiml);
  });
}
