import type { CallActor } from './call-actor.js';
import type { RelayActor } from './relay-actor.js';
import type { ConversationRelayTransport } from './relay-transport.js';

/**
 * Adapts a `CallActor` plus its Relay transport back to the socket-facing
 * `RelayActor` surface. The actor only ever sees the `VoiceSession` port.
 */
export function bindRelayVoiceActor(
  transport: ConversationRelayTransport,
  actor: CallActor,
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
    onMachineDetected: () => actor.onMachineDetected(),
  };
}
