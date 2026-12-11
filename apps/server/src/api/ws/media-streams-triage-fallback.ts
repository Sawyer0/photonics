import type { Logger } from '../../infra/logger.js';
import { buildConversationRelayTwiml } from '../../infra/twilio/twiml-builder.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';

export interface TriageRelayFallbackOptions {
  readonly twilioGateway?: Pick<TwilioGateway, 'redirectCall'>;
  readonly conversationRelayWsUrl?: string;
  readonly logger: Logger;
}

export interface TriageRelayFallbackParams {
  readonly callSid: string;
  readonly actorMode: 'INBOUND_TRIAGE' | 'USER_HITL';
  readonly callerNumber?: string;
  readonly twilioNumber?: string;
  readonly correlation: Record<string, string | undefined>;
}

/**
 * Redirects a triage call that cannot run on Media Streams to ConversationRelay
 * through Twilio REST. It never closes the socket: the call keeps its life.
 */
export async function redirectTriageToRelay(
  options: TriageRelayFallbackOptions,
  params: TriageRelayFallbackParams,
): Promise<boolean> {
  const relayWsUrl = options.conversationRelayWsUrl ?? '';
  if (options.twilioGateway === undefined || relayWsUrl.length === 0) {
    options.logger.error(
      { ...params.correlation, event: 'triage_relay_fallback_unavailable' },
      'Triage relay fallback is not wired; leaving the call open',
    );
    return false;
  }
  const twiml = buildConversationRelayTwiml({
    wsUrl: relayWsUrl,
    actorMode: params.actorMode,
    ...(params.callerNumber !== undefined ? { callerNumber: params.callerNumber } : {}),
    ...(params.twilioNumber !== undefined ? { twilioNumber: params.twilioNumber } : {}),
  });
  try {
    await options.twilioGateway.redirectCall({ callSid: params.callSid, twiml });
    options.logger.warn(
      { ...params.correlation, event: 'triage_redirected_to_relay' },
      'Redirected triage call to ConversationRelay after Media Streams failure',
    );
    return true;
  } catch (err: unknown) {
    options.logger.error(
      { ...params.correlation, err, event: 'triage_relay_fallback_failed' },
      'Failed to redirect triage call; leaving it open instead of dropping it',
    );
    return false;
  }
}
