import type { Logger } from '../logger.js';
import { ConfigError } from '../errors.js';
import type {
  AttachAiParticipantOptions,
  BridgeUserTakeoverOptions,
  CallSnapshot,
  ConferenceParticipant,
  DialCallResult,
  DialConferenceTargetOptions,
  DialUserHitlOptions,
  DisconnectParticipantOptions,
  ListParticipantsOptions,
  ParticipantCallResult,
  RedirectCallOptions,
  SendSmsOptions,
  SendSmsResult,
  SetParticipantHoldOptions,
  SetParticipantMutedOptions,
  TwilioGateway,
} from './twilio-gateway.js';

/**
 * Gateway decorator used while outbound SMS is on hold: every voice operation
 * is delegated unchanged, and `sendSms` is logged and skipped instead of
 * failing at Twilio.
 */
export class SmsSuppressedTwilioGateway implements TwilioGateway {
  private readonly inner: TwilioGateway;
  private readonly logger: Logger;

  public constructor(inner: TwilioGateway, logger: Logger) {
    this.inner = inner;
    this.logger = logger;
  }

  public dialConferenceTarget(
    options: DialConferenceTargetOptions,
  ): Promise<DialCallResult> {
    return this.inner.dialConferenceTarget(options);
  }

  public attachAiParticipant(
    options: AttachAiParticipantOptions,
  ): Promise<ParticipantCallResult> {
    return this.inner.attachAiParticipant(options);
  }

  public setParticipantHold(options: SetParticipantHoldOptions): Promise<void> {
    return this.inner.setParticipantHold(options);
  }

  public bridgeUserTakeover(
    options: BridgeUserTakeoverOptions,
  ): Promise<ParticipantCallResult> {
    return this.inner.bridgeUserTakeover(options);
  }

  public disconnectParticipant(options: DisconnectParticipantOptions): Promise<void> {
    return this.inner.disconnectParticipant(options);
  }

  public dialUserHitl(options: DialUserHitlOptions): Promise<DialCallResult> {
    return this.inner.dialUserHitl(options);
  }

  public cancelCall(callSid: string): Promise<void> {
    return this.inner.cancelCall(callSid);
  }

  public redirectCall(options: RedirectCallOptions): Promise<void> {
    return this.inner.redirectCall(options);
  }

  public listConferenceParticipants(
    options: ListParticipantsOptions,
  ): Promise<readonly ConferenceParticipant[]> {
    return this.inner.listConferenceParticipants(options);
  }

  public async sendSms(_options: SendSmsOptions): Promise<SendSmsResult> {
    this.logger.info(
      { event: 'sms_suppressed' },
      'Outbound SMS suppressed by OUTBOUND_SMS_ENABLED=false',
    );
    return { messageSid: 'SM_suppressed' };
  }

  public mintVoiceToken(identity: string): Promise<string> {
    return this.inner.mintVoiceToken(identity);
  }

  public setParticipantMuted(options: SetParticipantMutedOptions): Promise<void> {
    return this.inner.setParticipantMuted(options);
  }

  public completeConference(conferenceSid: string): Promise<void> {
    return this.inner.completeConference(conferenceSid);
  }

  public fetchCall(callSid: string): Promise<CallSnapshot> {
    if (this.inner.fetchCall === undefined) {
      throw new ConfigError(
        'The configured Twilio gateway cannot reconcile calls before cleanup',
      );
    }
    return this.inner.fetchCall(callSid);
  }
}
