import type { LlmGateway } from '../../infra/llm/llm-gateway.js';
import type { Logger } from '../../infra/logger.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import type { ActorRegistry } from '../../modules/call-actor/actor-registry.js';
import { InboundTriageActor } from '../../modules/call-actor/inbound-triage-actor.js';
import type {
  CounterpartyActorFactory,
  InboundTriagePort,
} from '../../modules/call-actor/inbound-triage-port.js';
import { bindMediaStreamsVoiceActor } from '../../modules/call-actor/media-streams-voice-actor.js';
import type { RelayActor } from '../../modules/call-actor/relay-actor.js';
import {
  createMediaTransport,
  type MediaStreamSocket,
  type MediaTransportFactoryDeps,
} from './media-streams-session-factory.js';
import { redirectTriageToRelay } from './media-streams-triage-fallback.js';

export interface MediaStreamsTriageDeps extends MediaTransportFactoryDeps {
  readonly llm: LlmGateway;
  readonly actorRegistry: ActorRegistry;
  readonly logger: Logger;
  readonly twilioGateway?: Pick<TwilioGateway, 'redirectCall'>;
  readonly conversationRelayWsUrl?: string;
  readonly createInboundTriagePort?: (params: {
    readonly callerNumber: string;
    readonly twilioNumber: string;
    readonly mode: 'INBOUND_TRIAGE' | 'USER_HITL';
  }) => InboundTriagePort;
  readonly createCounterpartyActor?: CounterpartyActorFactory;
}

export interface MediaStreamsTriageParams {
  readonly streamSid: string;
  readonly callSid: string;
  readonly mode: 'INBOUND_TRIAGE' | 'USER_HITL';
  readonly callerNumber?: string;
  readonly twilioNumber?: string;
  readonly targetCallId?: string;
}

/**
 * Starts triage on a Media Streams socket. On any failure it redirects the call
 * to ConversationRelay and returns undefined; it never closes the socket.
 */
export async function startMediaStreamsTriage(
  deps: MediaStreamsTriageDeps,
  ws: MediaStreamSocket,
  params: MediaStreamsTriageParams,
): Promise<RelayActor | undefined> {
  const correlation = {
    session_id: params.streamSid,
    call_sid: params.callSid,
    target_call_id: params.targetCallId,
  };
  const { callerNumber, twilioNumber } = params;
  const createInboundTriagePort = deps.createInboundTriagePort;
  if (
    callerNumber === undefined ||
    twilioNumber === undefined ||
    createInboundTriagePort === undefined
  ) {
    await redirectTriageToRelay(deps, {
      callSid: params.callSid,
      actorMode: params.mode,
      ...(callerNumber !== undefined ? { callerNumber } : {}),
      ...(twilioNumber !== undefined ? { twilioNumber } : {}),
      correlation,
    });
    return undefined;
  }
  try {
    const transport = createMediaTransport(
      deps,
      ws,
      params.streamSid,
      () => correlation,
      params.callSid,
    );
    await transport.start('initial');
    const triage = new InboundTriageActor({
      mode: params.mode,
      callerNumber,
      twilioNumber,
      clock: deps.clock,
      llm: deps.llm,
      logger: deps.logger,
      port: createInboundTriagePort({ callerNumber, twilioNumber, mode: params.mode }),
      session: transport,
      ...(deps.createCounterpartyActor !== undefined
        ? { createCounterpartyActor: deps.createCounterpartyActor }
        : {}),
    });
    const relayActor = bindMediaStreamsVoiceActor(transport, triage);
    deps.actorRegistry.registerSession(params.streamSid, relayActor);
    return relayActor;
  } catch (err: unknown) {
    deps.logger.error(
      { ...correlation, err, event: 'triage_media_start_failed' },
      'Failed to start triage over Media Streams; redirecting to relay',
    );
    await redirectTriageToRelay(deps, {
      callSid: params.callSid,
      actorMode: params.mode,
      callerNumber,
      twilioNumber,
      correlation,
    });
    return undefined;
  }
}
