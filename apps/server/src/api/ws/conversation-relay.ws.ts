import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Logger } from '../../infra/logger.js';

export interface RelayWebSocket {
  on(event: 'message', listener: (data: Buffer) => void): void;
  close(code?: number, reason?: string): void;
}

export interface RelayWebSocketServer {
  on(event: 'connection', listener: (ws: RelayWebSocket, req: IncomingMessage) => void): void;
  emit(event: 'connection', ws: RelayWebSocket, req: IncomingMessage): boolean;
  handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    callback: (ws: RelayWebSocket) => void,
  ): void;
}
import type { TwilioSignatureVerifier } from '../../infra/twilio/signature.js';
import type { ActorRegistry } from '../../modules/call-actor/actor-registry.js';
import type { CallActor } from '../../modules/call-actor/call-actor.js';
import { parseIncomingRelayFrame } from '../../modules/call-actor/relay-protocol.js';

export interface ConversationRelayWsOptions {
  readonly wss: RelayWebSocketServer;
  readonly publicBaseUrl: string;
  readonly signatureVerifier: TwilioSignatureVerifier;
  readonly actorRegistry: ActorRegistry;
  readonly logger: Logger;
}

export function attachConversationRelayWs(options: ConversationRelayWsOptions): {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
} {
  options.wss.on('connection', (ws: RelayWebSocket) => {
    let boundActor: CallActor | undefined;

    ws.on('message', (rawBuffer: Buffer) => {
      void (async () => {
        try {
          const parsedJson: unknown = JSON.parse(rawBuffer.toString('utf8'));
          const frame = parseIncomingRelayFrame(parsedJson);

          if (frame.type === 'setup') {
            const targetCallId = frame.customParameters?.['targetCallId'];
            boundActor =
              (targetCallId !== undefined
                ? options.actorRegistry.getByCallId(targetCallId)
                : undefined) ?? options.actorRegistry.getBySessionId(frame.sessionId);

            if (boundActor === undefined) {
              options.logger.warn(
                {
                  event: 'relay_actor_not_found',
                  session_id: frame.sessionId,
                  target_call_id: targetCallId,
                },
                'No CallActor registered for ConversationRelay setup',
              );
              ws.close(1008, 'Unknown call actor');
              return;
            }
            if (targetCallId !== undefined) {
              options.actorRegistry.bindSession(targetCallId, frame.sessionId);
            }
          }

          if (boundActor === undefined) {
            ws.close(1008, 'Setup required');
            return;
          }
          await boundActor.handleFrame(frame);
        } catch (err: unknown) {
          options.logger.error(
            { event: 'relay_ws_frame_error', err },
            'Failed to process ConversationRelay frame',
          );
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

      const valid = options.signatureVerifier.verify({
        publicBaseUrl: options.publicBaseUrl,
        requestUrl: req.url ?? '/',
        params: {},
        signature,
      });

      if (!valid) {
        options.logger.warn(
          { event: 'relay_ws_unauthorized', url: req.url },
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
