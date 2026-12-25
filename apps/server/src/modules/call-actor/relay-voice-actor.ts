import type { RelayActor } from './relay-actor.js';
import type { ConversationRelayTransport } from './relay-transport.js';
import type { VoiceActorControl } from './voice-actor-control.js';

/**
 * Adapts a voice actor plus its Relay transport back to the socket-facing
 * `RelayActor` surface. The actor only ever sees the `VoiceSession` port.
 */
export function bindRelayVoiceActor(
  transport: ConversationRelayTransport,
  actor: VoiceActorControl,
): RelayActor {
  return {
    handleFrame: (raw) => transport.receive(raw),
    getRelaySessionId: () => transport.getRelaySessionId(),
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
