import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Clock } from '../../infra/clock.js';
import type { LlmGateway } from '../../infra/llm/llm-gateway.js';
import type { Logger } from '../../infra/logger.js';
import type { SttGateway } from '../../infra/stt/stt-gateway.js';
import type { TtsGateway } from '../../infra/tts/tts-gateway.js';
import type { TwilioSignatureVerifier } from '../../infra/twilio/signature.js';
import type { ActorRegistry } from '../../modules/call-actor/actor-registry.js';
import { CallActor } from '../../modules/call-actor/call-actor.js';
import { describeHardConstraint } from '../../modules/call-actor/constraint-description.js';
import { resolveFreightMilestone } from '../../modules/call-actor/freight-milestone-scripts.js';
import {
  parseMediaStreamFrame,
  serializeMediaStreamFrame,
} from '../../modules/call-actor/media-streams-protocol.js';
import { MediaStreamsTransport } from '../../modules/call-actor/media-streams-transport.js';
import { bindMediaStreamsVoiceActor } from '../../modules/call-actor/media-streams-voice-actor.js';
import type { RelayActor } from '../../modules/call-actor/relay-actor.js';
import type { CoordinatorPort } from '../../modules/call-actor/tool-executor.js';
import { TurnDetector } from '../../modules/call-actor/turn-detector.js';
import type { EventBus } from '../../modules/coordinator/event-bus.js';
import {
  buildWssBaseUrl,
  MAX_MALFORMED_FRAMES,
  TERMINAL_CALL_STATUSES,
  type RelayRehydrationSource,
  type RelayWebSocket,
  type RelayWebSocketServer,
} from './conversation-relay.ws.js';

/** RMS threshold for the energy VAD over 16-bit PCM. */
export const DEFAULT_VAD_ENERGY_THRESHOLD = 500;

export interface MediaStreamsWsOptions {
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
  readonly stt: SttGateway;
  readonly tts: TtsGateway;
  readonly vadMinSpeechMs: number;
  readonly vadEndSilenceMs: number;
  readonly eventBus?: EventBus;
}

function handleMalformedFrame(
  options: MediaStreamsWsOptions,
  ws: RelayWebSocket,
  previousCount: number,
  err: unknown,
  correlation: Record<string, string | undefined>,
): number {
  const count = previousCount + 1;
  options.logger.warn(
    { ...correlation, event: 'media_streams_malformed_frame', malformed_count: count, err },
    'Malformed Media Streams frame',
  );
  if (count >= MAX_MALFORMED_FRAMES) {
    options.logger.error(
      { event: 'media_streams_malformed_limit', malformed_count: count },
      'Closing Media Streams socket after consecutive malformed frames',
    );
    ws.close(1007, 'Too many consecutive malformed messages');
    return 0;
  }
  return count;
}

async function rehydrateCallActor(
  options: MediaStreamsWsOptions,
  ws: RelayWebSocket,
  targetCallId: string,
  streamSid: string,
): Promise<RelayActor | undefined> {
  const checkpoint = await options.rehydrationSource.getCheckpoint(targetCallId);
  if (checkpoint === undefined || TERMINAL_CALL_STATUSES.has(checkpoint.status)) {
    return undefined;
  }
  const spec = await options.rehydrationSource.getCampaignSpec(checkpoint.campaign_id);
  if (spec === undefined) {
    return undefined;
  }
  const blackboard = await options.rehydrationSource.getBlackboard(checkpoint.campaign_id);
  const milestone = spec.plugin_id === 'freight-swarm'
    ? resolveFreightMilestone(spec, checkpoint.target_id)
    : undefined;
  const transport = new MediaStreamsTransport({
    streamSid,
    sendFrame: (frame) => { ws.send(serializeMediaStreamFrame(frame)); },
    closeSocket: (code, reason) => { ws.close(code, reason); },
    stt: options.stt,
    tts: options.tts,
    turnDetector: new TurnDetector({
      clock: options.clock,
      minSpeechMs: options.vadMinSpeechMs,
      endSilenceMs: options.vadEndSilenceMs,
      energyThreshold: DEFAULT_VAD_ENERGY_THRESHOLD,
    }),
    logger: options.logger,
    correlation: () => ({
      campaign_id: checkpoint.campaign_id,
      target_call_id: targetCallId,
    }),
  });
  await transport.start('initial');
  const actor = new CallActor({
    campaignId: checkpoint.campaign_id,
    targetCallId,
    targetName: checkpoint.target_name,
    goal: spec.goal,
    hardConstraints: spec.hard_constraints.map(describeHardConstraint),
    disclosureText: options.disclosureText,
    sttHints: spec.stt_hints ?? [],
    initialBlackboard: blackboard,
    clock: options.clock,
    llm: options.llm,
    logger: options.logger,
    coordinator: options.coordinator,
    session: transport,
    ...(options.eventBus !== undefined ? { eventBus: options.eventBus } : {}),
    ...(spec.twilio_from_number !== undefined
      ? { callerIdE164: spec.twilio_from_number }
      : {}),
    ...(spec.fan_in_mode === 'COLLECT_AND_RANK' ? { collectContactDetails: true } : {}),
    enableFreightExceptionGate: spec.plugin_id === 'freight-swarm',
    ...(milestone !== undefined ? { milestone } : {}),
  });
  if (checkpoint.resume_anchor !== null) {
    actor.seedResumeSummary(checkpoint.resume_anchor.summary);
  }
  const relayActor = bindMediaStreamsVoiceActor(transport, actor);
  options.actorRegistry.register(targetCallId, relayActor);
  options.actorRegistry.bindSession(targetCallId, streamSid);
  return relayActor;
}

export function attachMediaStreamsWs(options: MediaStreamsWsOptions): {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
} {
  options.wss.on('connection', (ws: RelayWebSocket) => {
    let boundActor: RelayActor | undefined;
    let streamSid: string | undefined;
    let boundTargetCallId: string | undefined;
    let malformedCount = 0;
    let socketClosed = false;

    ws.on('close', () => {
      socketClosed = true;
      if (boundTargetCallId !== undefined) {
        options.actorRegistry.remove(boundTargetCallId);
      }
      if (streamSid !== undefined) {
        options.actorRegistry.removeSession(streamSid);
      }
      boundActor?.close();
    });

    ws.on('message', (rawBuffer: Buffer) => {
      void (async () => {
        if (socketClosed) {
          return;
        }
        let raw: unknown;
        try {
          raw = JSON.parse(rawBuffer.toString('utf8'));
        } catch (err: unknown) {
          const correlation = streamSid === undefined ? {} : { session_id: streamSid };
          malformedCount = handleMalformedFrame(options, ws, malformedCount, err, correlation);
          socketClosed = malformedCount === 0;
          return;
        }
        try {
          const frame = parseMediaStreamFrame(raw);
          malformedCount = 0;
          if (frame.event === 'start') {
            streamSid = frame.streamSid;
            const params = frame.start.customParameters ?? {};
            const targetCallId = params['targetCallId'];
            boundActor =
              (targetCallId !== undefined
                ? options.actorRegistry.getByCallId(targetCallId)
                : undefined) ?? options.actorRegistry.getBySessionId(frame.streamSid);
            if (
              boundActor === undefined &&
              targetCallId !== undefined &&
              params['actorMode'] !== 'INBOUND_TRIAGE'
            ) {
              boundActor = await rehydrateCallActor(options, ws, targetCallId, frame.streamSid);
            }
            if (boundActor === undefined) {
              options.logger.warn(
                {
                  event: 'media_streams_actor_not_found',
                  session_id: frame.streamSid,
                  target_call_id: targetCallId,
                  actor_mode: params['actorMode'],
                },
                'No CallActor registered for Media Streams start',
              );
              socketClosed = true;
              ws.close(1008, 'Unknown call actor');
              return;
            }
            if (targetCallId !== undefined) {
              boundTargetCallId = targetCallId;
              options.actorRegistry.bindSession(targetCallId, frame.streamSid);
            }
          }
          if (boundActor === undefined) {
            ws.close(1008, 'Setup required');
            return;
          }
          await boundActor.handleFrame(frame);
        } catch (err: unknown) {
          const correlation = streamSid === undefined ? {} : { session_id: streamSid };
          malformedCount = handleMalformedFrame(options, ws, malformedCount, err, correlation);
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
          { event: 'media_streams_ws_unauthorized', url: requestUrl },
          'Rejected Media Streams WebSocket upgrade due to invalid Twilio signature',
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
