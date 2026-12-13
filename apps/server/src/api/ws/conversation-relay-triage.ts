import type { Clock } from '../../infra/clock.js';
import type { LlmGateway } from '../../infra/llm/llm-gateway.js';
import type { Logger } from '../../infra/logger.js';
import { InboundTriageActor } from '../../modules/call-actor/inbound-triage-actor.js';
import type {
  CounterpartyActorFactory,
  InboundTriagePort,
} from '../../modules/call-actor/inbound-triage-port.js';
import type { RelayActor } from '../../modules/call-actor/relay-actor.js';
import { ConversationRelayTransport } from '../../modules/call-actor/relay-transport.js';
import { bindRelayVoiceActor } from '../../modules/call-actor/relay-voice-actor.js';
import type { RelayWebSocket } from './conversation-relay-protocol.js';

export interface RelayTriageDeps {
  readonly clock: Clock;
  readonly llm: LlmGateway;
  readonly logger: Logger;
  readonly createInboundTriagePort?: (params: {
    readonly callerNumber: string;
    readonly twilioNumber: string;
    readonly mode: 'INBOUND_TRIAGE' | 'USER_HITL';
  }) => InboundTriagePort;
  readonly createCounterpartyActor?: CounterpartyActorFactory;
}

export interface RelayTriageParams {
  readonly sessionId: string;
  readonly mode: 'INBOUND_TRIAGE' | 'USER_HITL';
  readonly callerNumber: string;
  readonly twilioNumber: string;
  readonly targetCallId?: string;
}

/** Builds a triage actor over ConversationRelay and binds it for the registry. */
export function startRelayTriage(
  deps: RelayTriageDeps,
  ws: RelayWebSocket,
  params: RelayTriageParams,
): RelayActor {
  const transport = new ConversationRelayTransport({
    sendFrame: (serializedFrame) => { ws.send(serializedFrame); },
    logger: deps.logger,
    correlation: () => ({
      session_id: params.sessionId,
      target_call_id: params.targetCallId,
    }),
  });
  const triage = new InboundTriageActor({
    mode: params.mode,
    callerNumber: params.callerNumber,
    twilioNumber: params.twilioNumber,
    clock: deps.clock,
    llm: deps.llm,
    logger: deps.logger,
    port: deps.createInboundTriagePort?.({
      callerNumber: params.callerNumber,
      twilioNumber: params.twilioNumber,
      mode: params.mode,
    }) ?? {
      resolveCallerProfile: async () => ({
        kind: 'UNKNOWN',
        displayName: 'New driver',
        carrier: null,
        loadId: null,
        lane: null,
      }),
      recoverCallback: async () => ({ kind: 'NONE', candidates: [] }),
      verifyCampaignPin: async () => ({ verified: false, locked: false }),
      getAuthorizedSwarmStatus: async () => null,
      resolveHitlVoice: async () => ({ resolved: false, reason: 'UNAVAILABLE' }),
      startVoiceLaunch: async () => ({ accepted: false, reason: 'unavailable' }),
    },
    session: transport,
    ...(deps.createCounterpartyActor !== undefined
      ? { createCounterpartyActor: deps.createCounterpartyActor }
      : {}),
  });
  return bindRelayVoiceActor(transport, triage);
}
