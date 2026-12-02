import twilio from 'twilio';
import { executeWithRetry, type SleepFn } from '../retry-policy.js';
import type {
  AttachAiParticipantOptions,
  BridgeUserTakeoverOptions,
  DialCallResult,
  DialConferenceTargetOptions,
  DialUserHitlOptions,
  DisconnectParticipantOptions,
  ParticipantCallResult,
  SendSmsOptions,
  SendSmsResult,
  SetParticipantHoldOptions,
  TwilioGateway,
} from './twilio-gateway.js';

export interface TwilioSdkParticipantContext {
  update(params: { readonly hold?: boolean; readonly holdUrl?: string }): Promise<unknown>;
  remove(): Promise<unknown>;
}

export interface TwilioSdkConferenceContext {
  participants: ((callSid: string) => TwilioSdkParticipantContext) & {
    create(params: {
      readonly from: string;
      readonly to: string;
      readonly earlyMedia?: boolean;
      readonly endConferenceOnExit?: boolean;
      readonly statusCallback?: string;
      readonly statusCallbackEvent?: string[];
    }): Promise<{ readonly callSid: string }>;
  };
}

export interface TwilioSdkClient {
  calls: ((callSid: string) => {
    update(params: { readonly status: 'canceled' | 'completed' }): Promise<unknown>;
  }) & {
    create(params: {
      readonly to: string;
      readonly from: string;
      readonly url: string;
      readonly statusCallback?: string;
      readonly statusCallbackEvent?: string[];
      readonly machineDetection?: string;
      readonly timeout?: number;
    }): Promise<{ readonly sid: string }>;
  };
  conferences(conferenceSidOrName: string): TwilioSdkConferenceContext;
  messages: {
    create(params: {
      readonly to: string;
      readonly from: string;
      readonly body: string;
    }): Promise<{ readonly sid: string }>;
  };
}

export interface TwilioClientConfig {
  readonly accountSid: string;
  readonly authToken: string;
  readonly apiKeySid: string;
  readonly apiKeySecret: string;
  readonly twimlAppSid: string;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly sdkClient?: TwilioSdkClient;
  readonly sleep?: SleepFn;
  readonly random?: () => number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 200;
const DEFAULT_MAX_DELAY_MS = 2_000;
const VOICE_TOKEN_TTL_SECONDS = 3600;

export class TwilioClient implements TwilioGateway {
  private readonly sdk: TwilioSdkClient;
  private readonly accountSid: string;
  private readonly apiKeySid: string;
  private readonly apiKeySecret: string;
  private readonly twimlAppSid: string;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly sleep: SleepFn | undefined;
  private readonly random: (() => number) | undefined;

  public constructor(config: TwilioClientConfig) {
    this.accountSid = config.accountSid;
    this.apiKeySid = config.apiKeySid;
    this.apiKeySecret = config.apiKeySecret;
    this.twimlAppSid = config.twimlAppSid;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxAttempts = config.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.baseDelayMs = config.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
    this.maxDelayMs = config.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
    this.sleep = config.sleep;
    this.random = config.random;
    this.sdk = config.sdkClient ?? twilio(config.accountSid, config.authToken);
  }

  public async dialConferenceTarget(
    options: DialConferenceTargetOptions,
  ): Promise<DialCallResult> {
    return this.runWithRetry('twilio.dialConferenceTarget', async () => {
      const call = await this.sdk.calls.create({
        to: options.to,
        from: options.from,
        url: options.twimlUrl,
        statusCallback: options.statusCallbackUrl,
        statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
        ...(options.machineDetection !== undefined
          ? { machineDetection: options.machineDetection }
          : {}),
      });
      return { callSid: call.sid };
    });
  }

  public async attachAiParticipant(
    options: AttachAiParticipantOptions,
  ): Promise<ParticipantCallResult> {
    return this.runWithRetry('twilio.attachAiParticipant', async () => {
      const participant = await this.sdk.conferences(options.conferenceName).participants.create({
        from: options.from,
        to: `app:${options.conferenceName}`,
        earlyMedia: true,
        endConferenceOnExit: false,
        statusCallback: options.statusCallbackUrl,
        statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
      });
      return { callSid: participant.callSid };
    });
  }

  public async setParticipantHold(options: SetParticipantHoldOptions): Promise<void> {
    await this.runWithRetry('twilio.setParticipantHold', async () => {
      await this.sdk
        .conferences(options.conferenceSid)
        .participants(options.callSid)
        .update({
          hold: options.hold,
          ...(options.holdUrl !== undefined ? { holdUrl: options.holdUrl } : {}),
        });
    });
  }

  public async bridgeUserTakeover(
    options: BridgeUserTakeoverOptions,
  ): Promise<ParticipantCallResult> {
    return this.runWithRetry('twilio.bridgeUserTakeover', async () => {
      const participant = await this.sdk.conferences(options.conferenceName).participants.create({
        from: options.from,
        to: options.userPhone,
        endConferenceOnExit: true,
        statusCallback: options.statusCallbackUrl,
        statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
      });
      return { callSid: participant.callSid };
    });
  }

  public async disconnectParticipant(options: DisconnectParticipantOptions): Promise<void> {
    await this.runWithRetry('twilio.disconnectParticipant', async () => {
      await this.sdk
        .conferences(options.conferenceSid)
        .participants(options.callSid)
        .remove();
    });
  }

  public async dialUserHitl(options: DialUserHitlOptions): Promise<DialCallResult> {
    return this.runWithRetry('twilio.dialUserHitl', async () => {
      const call = await this.sdk.calls.create({
        to: options.to,
        from: options.from,
        url: options.twimlUrl,
        statusCallback: options.statusCallbackUrl,
        statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
        timeout: options.timeoutSeconds,
      });
      return { callSid: call.sid };
    });
  }

  public async cancelCall(callSid: string): Promise<void> {
    await this.runWithRetry('twilio.cancelCall', async () => {
      await this.sdk.calls(callSid).update({ status: 'canceled' });
    });
  }

  public async sendSms(options: SendSmsOptions): Promise<SendSmsResult> {
    return this.runWithRetry('twilio.sendSms', async () => {
      const message = await this.sdk.messages.create({
        to: options.to,
        from: options.from,
        body: options.body,
      });
      return { messageSid: message.sid };
    });
  }

  public async mintVoiceToken(identity: string): Promise<string> {
    const AccessToken = twilio.jwt.AccessToken;
    const VoiceGrant = AccessToken.VoiceGrant;
    const token = new AccessToken(
      this.accountSid,
      this.apiKeySid,
      this.apiKeySecret,
      { identity, ttl: VOICE_TOKEN_TTL_SECONDS },
    );
    const grant = new VoiceGrant({
      outgoingApplicationSid: this.twimlAppSid,
      incomingAllow: true,
    });
    token.addGrant(grant);
    return token.toJwt();
  }

  private runWithRetry<T>(
    operationName: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    return executeWithRetry(operationName, () => fn(), {
      maxAttempts: this.maxAttempts,
      baseDelayMs: this.baseDelayMs,
      maxDelayMs: this.maxDelayMs,
      timeoutMs: this.timeoutMs,
      ...(this.sleep !== undefined ? { sleep: this.sleep } : {}),
      ...(this.random !== undefined ? { random: this.random } : {}),
    });
  }
}
