import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Logger } from '../infra/logger.js';
import type { TwilioSignatureVerifier } from '../infra/twilio/signature.js';
import { buildConversationRelayTwiml } from '../infra/twilio/twiml-builder.js';
import {
  openingLine,
  parseSimDriverScenario,
  replyToPrompt,
} from '../modules/demo-simulator/driver-scenario.js';
import {
  parseIncomingRelayFrame,
  serializeOutgoingRelayFrame,
} from '../modules/call-actor/relay-protocol.js';
import { verifyTwilioSignatureOrThrow } from './http/twilio-signature-guard.js';
import { buildWssBaseUrl } from './ws/conversation-relay.ws.js';

export interface SimDriverRoutesOptions {
  readonly publicBaseUrl: string;
  readonly signatureVerifier: TwilioSignatureVerifier;
  readonly logger: Logger;
}

const SimParamsSchema = z.object({ scenario: z.string().min(1) });

/**
 * Local demo driver: a TwiML route plus a ConversationRelay-compatible
 * WebSocket that plays the driver. Registered only when
 * `DEMO_SIMULATOR_ENABLED` is true.
 */
export function registerSimDriverRoutes(
  app: FastifyInstance,
  options: SimDriverRoutesOptions,
): void {
  app.post('/twiml/sim-driver/:scenario', async (request, reply) => {
    verifyTwilioSignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const params = SimParamsSchema.parse(request.params);
    const scenario = parseSimDriverScenario(params.scenario);
    if (scenario === undefined) {
      return reply.status(404).send({ error: 'unknown scenario' });
    }
    const wsUrl =
      `${options.publicBaseUrl.replace(/^http/u, 'ws')}/v1/ws/sim-driver/${scenario}`;
    return reply
      .status(200)
      .type('application/xml')
      .send(buildConversationRelayTwiml({ wsUrl }));
  });

  app.get('/v1/ws/sim-driver/:scenario', { websocket: true }, (socket, req) => {
    const signatureHeader = req.headers['x-twilio-signature'];
    const signature =
      typeof signatureHeader === 'string' ? signatureHeader : undefined;
    const signedBaseUrl = buildWssBaseUrl(options.publicBaseUrl);
    const valid =
      signedBaseUrl !== undefined &&
      options.signatureVerifier.verify({
        publicBaseUrl: signedBaseUrl,
        requestUrl: req.url,
        params: {},
        signature,
      });
    if (!valid) {
      options.logger.warn(
        { event: 'sim_driver_ws_unauthorized', url: req.url },
        'Rejected simulator WebSocket upgrade due to invalid Twilio signature',
      );
      socket.close(1008, 'Forbidden');
      return;
    }
    const params = SimParamsSchema.safeParse(req.params);
    const scenario = params.success
      ? parseSimDriverScenario(params.data.scenario)
      : undefined;
    if (scenario === undefined) {
      socket.close(1008, 'Unknown scenario');
      return;
    }

    let turnIndex = 0;
    socket.on('message', (raw: Buffer) => {
      let frame;
      try {
        frame = parseIncomingRelayFrame(JSON.parse(raw.toString('utf8')));
      } catch {
        return;
      }
      if (frame.type === 'setup') {
        socket.send(
          serializeOutgoingRelayFrame({
            type: 'text',
            token: openingLine(scenario),
            last: true,
            interruptible: false,
            preemptible: false,
          }),
        );
        return;
      }
      if (frame.type === 'prompt') {
        turnIndex += 1;
        socket.send(
          serializeOutgoingRelayFrame({
            type: 'text',
            token: replyToPrompt(scenario, frame.voicePrompt, turnIndex),
            last: true,
            interruptible: true,
            preemptible: true,
          }),
        );
      }
    });
  });
}
