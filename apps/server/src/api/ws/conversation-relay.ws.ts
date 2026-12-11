import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Clock } from '../../infra/clock.js';
import type { LlmGateway } from '../../infra/llm/llm-gateway.js';
import type { Logger } from '../../infra/logger.js';
import type { TwilioSignatureVerifier } from '../../infra/twilio/signature.js';
import type { ActorRegistry } from '../../modules/call-actor/actor-registry.js';
import type {
  CounterpartyActorFactory,
  InboundTriagePort,
} from '../../modules/call-actor/inbound-triage-port.js';
import type { RelayActor } from '../../modules/call-actor/relay-actor.js';
import { parseIncomingRelayFrame } from '../../modules/call-actor/relay-protocol.js';
import type { CoordinatorPort } from '../../modules/call-actor/coordinator-port.js';
import type { EventBus } from '../../modules/coordinator/event-bus.js';
import { rehydrateRelayCallActor } from './conversation-relay-rehydration.js';
import { startRelayTriage } from './conversation-relay-triage.js';
import {
  buildWssBaseUrl,
  MAX_MALFORMED_FRAMES,
  type RelayRehydrationSource,
  type RelayWebSocket,
  type RelayWebSocketServer,
} from './conversation-relay-protocol.js';

export {
  MAX_MALFORMED_FRAMES,
  TERMINAL_CALL_STATUSES,
  buildWssBaseUrl,
} from './conversation-relay-protocol.js';
export type {
  RelayRehydrationSource,
  RelayWebSocket,
  RelayWebSocketServer,
} from './conversation-relay-protocol.js';

export interface ConversationRelayWsOptions {
  readonly wss: RelayWebSocketServer;
  readonly publicBaseUrl: string;
  readonly signatureVerifier: TwilioSignatureVerifier;
  readonly actorRegistry: ActorRegistry;
  readonly rehydrationSource: RelayRehydrationSource;
  readonly clock: Clock;
  readonly llm: LlmGateway;
  readonly coordinator: CoordinatorPort;
  readonly disclosureText: string;
  readonly logger: Logger;
  readonly eventBus?: EventBus;
  readonly createInboundTriagePort?: (params: {
    readonly callerNumber: string;
    readonly twilioNumber: string;
    readonly mode: 'INBOUND_TRIAGE' | 'USER_HITL';
  }) => InboundTriagePort;
  readonly createCounterpartyActor?: CounterpartyActorFactory;
}

function frameCorrelation(raw: unknown): Record<string, string | undefined> {
  if (typeof raw !== 'object' || raw === null) { return {}; }
  const record: Record<string, unknown> = { ...raw };
  const correlation: Record<string, string | undefined> = {
    session_id: typeof record['sessionId'] === 'string' ? record['sessionId'] : undefined,
  };
  const params = record['customParameters'];
  if (typeof params === 'object' && params !== null) {
    const values: Record<string, unknown> = { ...params };
    correlation['campaign_id'] = typeof values['campaignId'] === 'string'
      ? values['campaignId'] : undefined;
    correlation['target_call_id'] = typeof values['targetCallId'] === 'string'
      ? values['targetCallId'] : undefined;
  }
  return correlation;
}

function handleMalformedFrame(
  options: ConversationRelayWsOptions,
  ws: RelayWebSocket,
  previousCount: number,
  err: unknown,
  correlation: Record<string, string | undefined>,
): number {
  const count = previousCount + 1;
  options.logger.warn(
    { ...correlation, event: 'relay_malformed_frame', malformed_count: count, err },
    'Malformed ConversationRelay frame',
  );
  if (count >= MAX_MALFORMED_FRAMES) {
    options.logger.error(
      { event: 'relay_malformed_limit', malformed_count: count },
      'Closing ConversationRelay socket after consecutive malformed frames',
    );
    ws.close(1007, 'Too many consecutive malformed messages');
    return 0;
  }
  return count;
}

export function attachConversationRelayWs(options: ConversationRelayWsOptions): {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
} {
  options.wss.on('connection', (ws: RelayWebSocket) => {
    let boundActor: RelayActor | undefined;
    let sessionId: string | undefined;
    let boundTargetCallId: string | undefined;
    let malformedCount = 0;
    let socketClosed = false;

    ws.on('close', () => {
      socketClosed = true;
      if (boundTargetCallId !== undefined) {
        options.actorRegistry.remove(boundTargetCallId);
      }
      if (sessionId !== undefined) {
        options.actorRegistry.removeSession(sessionId);
      }
      boundActor?.close();
    });

    ws.on('message', (rawBuffer: Buffer) => {
      void (async () => {
        if (socketClosed) { return; }
        let raw: unknown;
        try {
          raw = JSON.parse(rawBuffer.toString('utf8'));
        } catch (err: unknown) {
          const correlation = sessionId === undefined ? {} : { session_id: sessionId };
          malformedCount = handleMalformedFrame(
            options, ws, malformedCount, err, correlation,
          );
          socketClosed = malformedCount === 0;
          return;
        }
        try {
          const frame = parseIncomingRelayFrame(raw);
          malformedCount = 0;
          if (frame.type === 'setup') {
            sessionId = frame.sessionId;
            const targetCallId = frame.customParameters?.['targetCallId'];
            const actorMode = frame.customParameters?.['actorMode'];
            const callerNumber = frame.customParameters?.['callerNumber'];
            const twilioNumber = frame.customParameters?.['twilioNumber'];
            boundActor =
              (targetCallId !== undefined
                ? options.actorRegistry.getByCallId(targetCallId)
                : undefined) ?? options.actorRegistry.getBySessionId(frame.sessionId);
            if (
              boundActor === undefined &&
              (actorMode === 'INBOUND_TRIAGE' || actorMode === 'USER_HITL') &&
              callerNumber !== undefined &&
              twilioNumber !== undefined &&
              options.createInboundTriagePort !== undefined
            ) {
              boundActor = startRelayTriage(options, ws, {
                sessionId: frame.sessionId,
                mode: actorMode,
                callerNumber,
                twilioNumber,
                ...(targetCallId !== undefined ? { targetCallId } : {}),
              });
              options.actorRegistry.registerSession(frame.sessionId, boundActor);
            }
            if (boundActor === undefined && targetCallId !== undefined &&
                (frame.connectionType === 'reconnect' ||
                 frame.connectionType === 'initial')) {
              boundActor = await rehydrateRelayCallActor(
                options, ws, targetCallId, frame.sessionId,
              );
            }
            if (boundActor === undefined) {
              options.logger.warn(
                {
                  ...frameCorrelation(raw),
                  event: 'relay_actor_not_found',
                  session_id: frame.sessionId,
                  target_call_id: targetCallId,
                },
                'No CallActor registered for ConversationRelay setup',
              );
              socketClosed = true;
              ws.close(1008, 'Unknown call actor');
              return;
            }
            if (targetCallId !== undefined) {
              boundTargetCallId = targetCallId;
              options.actorRegistry.bindSession(targetCallId, frame.sessionId);
            }
          }
          if (boundActor === undefined) {
            ws.close(1008, 'Setup required');
            return;
          }
          await boundActor.handleFrame(frame);
        } catch (err: unknown) {
          malformedCount = handleMalformedFrame(
            options, ws, malformedCount, err, frameCorrelation(raw),
          );
          socketClosed = malformedCount === 0;
        }
      })();
    });
  });

  return {
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
      const signatureHeader = req.headers['x-twilio-signature'];
      const signature =
        typeof signatureHeader === 'string'
          ? signatureHeader
          : Array.isArray(signatureHeader)
            ? signatureHeader[0]
            : undefined;
      const requestUrl = req.url ?? '/';
      const signedBaseUrl = buildWssBaseUrl(options.publicBaseUrl);
      const valid = signedBaseUrl !== undefined && options.signatureVerifier.verify({
        publicBaseUrl: signedBaseUrl,
        requestUrl,
        params: {},
        signature,
      });

      if (!valid) {
        options.logger.warn(
          { event: 'relay_ws_unauthorized', url: requestUrl },
          'Rejected ConversationRelay WebSocket upgrade due to invalid Twilio signature',
        );
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      options.wss.handleUpgrade(req, socket, head, (ws) => {
        options.wss.emit('connection', ws, req);
      });
    },
  };
}
