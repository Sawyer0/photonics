import type { Clock } from '../../infra/clock.js';
import type { Logger } from '../../infra/logger.js';
import type { SttGateway } from '../../infra/stt/stt-gateway.js';
import type { TtsGateway } from '../../infra/tts/tts-gateway.js';
import { serializeMediaStreamFrame } from '../../modules/call-actor/media-streams-protocol.js';
import { MediaStreamsTransport } from '../../modules/call-actor/media-streams-transport.js';
import { TurnDetector } from '../../modules/call-actor/turn-detector.js';

/** RMS threshold for the energy VAD over 16-bit PCM. */
export const DEFAULT_VAD_ENERGY_THRESHOLD = 500;

export interface MediaStreamSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface MediaTransportFactoryDeps {
  readonly clock: Clock;
  readonly logger: Logger;
  readonly stt: SttGateway;
  readonly tts: TtsGateway;
  readonly vadMinSpeechMs: number;
  readonly vadEndSilenceMs: number;
}

/** Builds a Media Streams `VoiceSession` wired to the socket and speech ports. */
export function createMediaTransport(
  deps: MediaTransportFactoryDeps,
  ws: MediaStreamSocket,
  streamSid: string,
  correlation: () => Record<string, string | undefined>,
  sessionId?: string,
): MediaStreamsTransport {
  return new MediaStreamsTransport({
    streamSid,
    ...(sessionId !== undefined ? { sessionId } : {}),
    sendFrame: (frame) => { ws.send(serializeMediaStreamFrame(frame)); },
    closeSocket: (code, reason) => { ws.close(code, reason); },
    stt: deps.stt,
    tts: deps.tts,
    turnDetector: new TurnDetector({
      clock: deps.clock,
      minSpeechMs: deps.vadMinSpeechMs,
      endSilenceMs: deps.vadEndSilenceMs,
      energyThreshold: DEFAULT_VAD_ENERGY_THRESHOLD,
    }),
    logger: deps.logger,
    correlation,
  });
}
