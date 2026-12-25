import { parseMediaStreamFrame } from './media-streams-protocol.js';
import type { MediaStreamsTransport } from './media-streams-transport.js';
import type { RelayActor } from './relay-actor.js';
import type { VoiceActorControl } from './voice-actor-control.js';

function assertNever(value: never): never {
  throw new Error(`Unhandled Media Streams frame: ${JSON.stringify(value)}`);
}

/**
 * Adapts a `CallActor` plus its Media Streams transport to the registry-facing
 * `RelayActor` surface. The actor only ever sees the `VoiceSession` port.
 */
export function bindMediaStreamsVoiceActor(
  transport: MediaStreamsTransport,
  actor: VoiceActorControl,
): RelayActor {
  return {
    handleFrame: async (raw) => {
      const frame = parseMediaStreamFrame(raw);
      switch (frame.event) {
        case 'media':
          await transport.receiveMedia(frame.media.payload);
          return;
        case 'mark':
          transport.receiveMark(frame.mark.name);
          return;
        case 'dtmf':
          await transport.receiveDtmf(frame.dtmf.digit);
          return;
        case 'stop':
          transport.notifyClosed({ reason: 'stream_stopped' });
          return;
        case 'connected':
        case 'start':
          return;
        default:
          assertNever(frame);
      }
    },
    getRelaySessionId: () => transport.getStreamSid(),
    tickTimers: () => actor.tickTimers(),
    close: () => {
      transport.notifyClosed({ reason: 'socket_closed' });
      actor.close();
    },
    onAmdHumanDetected: () => actor.onAmdHumanDetected(),
    onMachineDetected: () => actor.onMachineDetected?.(),
    enterNoteTakerMode: (binding) => actor.enterNoteTakerMode?.(binding),
    stopNoteTaker: async () => {
      await actor.stopNoteTaker?.();
    },
  };
}
