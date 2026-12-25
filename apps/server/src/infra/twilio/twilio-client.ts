import twilio from 'twilio';
import { ConfigError, InvalidTransitionError } from '../errors.js';
import {
  executeWithRetry,
  resolveRetryPolicyOptions,
  type RetryPolicyAdapterConfig,
  type RetryPolicyOptions,
} from '../retry-policy.js';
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
import { resolveUserDialTarget } from './user-dial-target.js';

export interface TwilioSdkParticipantContext {
  update(params: {
    readonly hold?: boolean;
    readonly holdUrl?: string;
    readonly muted?: boolean;
  }): Promise<unknown>;
  remove(): Promise<unknown>;
}

export interface TwilioSdkParticipantInstance {
  readonly callSid: string;
  readonly to?: string;
}

export interface TwilioSdkConferenceContext {
  update(params: { readonly status: 'completed' }): Promise<unknown>;
  participants: ((callSid: string) => TwilioSdkParticipantContext) & {
    create(params: {
      readonly from: string;
      readonly to: string;
      readonly url?: string;
      readonly earlyMedia?: boolean;
      readonly endConferenceOnExit?: boolean;
      readonly statusCallback?: string;
      readonly statusCallbackEvent?: string[];
    }): Promise<{ readonly callSid: string }>;
    list(): Promise<readonly TwilioSdkParticipantInstance[]>;
  };
}

export interface TwilioSdkClient {
  calls: ((callSid: string) => {
    update(params: {
      readonly status?: 'canceled' | 'completed';
      readonly twiml?: string;
    }): Promise<unknown>;
    fetch?(): Promise<{
      readonly status: string;
      readonly dateUpdated?: Date | string;
    }>;
  }) & {
    create(params: {
      readonly to: string;
      readonly from: string;
      readonly url: string;
      readonly statusCallback?: string;
      readonly statusCallbackEvent?: string[];
      readonly machineDetection?: string;
      readonly asyncAmd?: string;
      readonly asyncAmdStatusCallback?: string;
      readonly timeout?: number;
    }): Promise<{ readonly sid: string }>;
  };
  conferences: ((conferenceSidOrName: string) => TwilioSdkConferenceContext) & {
    list(params: {
      readonly friendlyName?: string;
      readonly status?: string;
      readonly limit?: number;
    }): Promise<readonly { readonly sid: string }[]>;
  };
  messages: {
    create(params: {
      readonly to: string;
      readonly from: string;
      readonly body: string;
    }): Promise<{ readonly sid: string }>;
  };
}

export interface TwilioClientConfig extends RetryPolicyAdapterConfig {
  readonly accountSid: string;
  readonly authToken: string;
  readonly apiKeySid?: string;
  readonly apiKeySecret?: string;
  readonly twimlAppSid?: string;
  readonly sdkClient?: TwilioSdkClient;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const VOICE_TOKEN_TTL_SECONDS = 3600;

export class TwilioClient implements TwilioGateway {
  private readonly sdk: TwilioSdkClient;
  private readonly accountSid: string;
  private readonly apiKeySid: string | undefined;
  private readonly apiKeySecret: string | undefined;
  private readonly twimlAppSid: string | undefined;
  private readonly retryPolicy: RetryPolicyOptions;
  private readonly conferenceSidCache = new Map<string, string>();

  public constructor(config: TwilioClientConfig) {
    this.accountSid = config.accountSid;
    this.apiKeySid = config.apiKeySid;
    this.apiKeySecret = config.apiKeySecret;
    this.twimlAppSid = config.twimlAppSid;
    this.retryPolicy = resolveRetryPolicyOptions(config, { timeoutMs: DEFAULT_TIMEOUT_MS });
    this.sdk = config.sdkClient ?? twilio(config.accountSid, config.authToken);
  }

  public async dialConferenceTarget(
    options: DialConferenceTargetOptions,
  ): Promise<DialCallResult> {
    if (options.to.startsWith('sim:')) {
      return { callSid: `sim_${options.to.slice('sim:'.length)}` };
    }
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
        ...(options.asyncAmd !== undefined
          ? { asyncAmd: String(options.asyncAmd) }
          : {}),
        ...(options.asyncAmdStatusCallback !== undefined
          ? { asyncAmdStatusCallback: options.asyncAmdStatusCallback }
          : {}),
      });
      return { callSid: call.sid };
    });
  }

  public async attachAiParticipant(
    options: AttachAiParticipantOptions,
  ): Promise<ParticipantCallResult> {
    if (this.twimlAppSid === undefined) {
      throw new ConfigError('TWILIO_TWIML_APP_SID is required to attach AI participant');
    }
    const twimlAppSid = this.twimlAppSid;
    return this.runWithRetry('twilio.attachAiParticipant', async () => {
      const participant = await this.sdk.conferences(options.conferenceName).participants.create({
        from: options.from,
        to: `app:${twimlAppSid}`,
        url: options.twimlUrl,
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
      const conferenceSid = await this.resolveConferenceSid(options.conferenceSid);
      await this.sdk
        .conferences(conferenceSid)
        .participants(options.callSid)
        .update({
          hold: options.hold,
          ...(options.holdUrl !== undefined ? { holdUrl: options.holdUrl } : {}),
        });
    });
  }

  private async resolveConferenceSid(nameOrSid: string): Promise<string> {
    if (/^CF[0-9a-fA-F]{32}$/u.test(nameOrSid)) {
      return nameOrSid;
    }
    const cached = this.conferenceSidCache.get(nameOrSid);
    if (cached) {
      return cached;
    }
    // Friendly name was stored historically; resolve to in-progress Conference SID.
    const found = await this.sdk.conferences.list({
      friendlyName: nameOrSid,
      status: 'in-progress',
      limit: 1,
    });
    const sid = found[0]?.sid;
    if (!sid) {
      throw new InvalidTransitionError(`Conference SID not found for friendly name: ${nameOrSid}`, { conference_name: nameOrSid });
    }
    this.conferenceSidCache.set(nameOrSid, sid);
    return sid;
  }

  public async setParticipantMuted(options: SetParticipantMutedOptions): Promise<void> {
    await this.runWithRetry('twilio.setParticipantMuted', async () => {
      const conferenceSid = await this.resolveConferenceSid(options.conferenceSid);
      await this.sdk
        .conferences(conferenceSid)
        .participants(options.callSid)
        .update({ muted: options.muted });
    });
  }

  public async completeConference(conferenceSid: string): Promise<void> {
    await this.runWithRetry('twilio.completeConference', async () => {
      const resolved = await this.resolveConferenceSid(conferenceSid);
      await this.sdk.conferences(resolved).update({ status: 'completed' });
      this.conferenceSidCache.delete(conferenceSid);
    });
  }

  public async bridgeUserTakeover(
    options: BridgeUserTakeoverOptions,
  ): Promise<ParticipantCallResult> {
    return this.runWithRetry('twilio.bridgeUserTakeover', async () => {
      const participant = await this.sdk.conferences(options.conferenceName).participants.create({
        from: options.from,
        to: resolveUserDialTarget(options.userEndpoint),
        endConferenceOnExit: true,
        statusCallback: options.statusCallbackUrl,
        statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
      });
      return { callSid: participant.callSid };
    });
  }

  public async disconnectParticipant(options: DisconnectParticipantOptions): Promise<void> {
    await this.runWithRetry('twilio.disconnectParticipant', async () => {
      const conferenceSid = await this.resolveConferenceSid(options.conferenceSid);
      await this.sdk
        .conferences(conferenceSid)
        .participants(options.callSid)
        .remove();
    });
  }

  public async dialUserHitl(options: DialUserHitlOptions): Promise<DialCallResult> {
    const to = resolveUserDialTarget(options.to);
    return this.runWithRetry('twilio.dialUserHitl', async () => {
      const call = await this.sdk.calls.create({
        to,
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

  public async redirectCall(options: RedirectCallOptions): Promise<void> {
    await this.runWithRetry('twilio.redirectCall', async () => {
      await this.sdk.calls(options.callSid).update({ twiml: options.twiml });
    });
  }

  public async fetchCall(callSid: string): Promise<CallSnapshot> {
    return this.runWithRetry('twilio.fetchCall', async () => {
      const callContext = this.sdk.calls(callSid);
      if (callContext.fetch === undefined) {
        throw new ConfigError('The Twilio SDK client cannot fetch call state');
      }
      const call = await callContext.fetch();
      const updated = call.dateUpdated;
      const updatedAtMs =
        updated instanceof Date
          ? updated.getTime()
          : updated !== undefined
            ? Date.parse(updated)
            : undefined;
      return {
        callSid,
        status: call.status,
        ...(updatedAtMs !== undefined && !Number.isNaN(updatedAtMs)
          ? { updatedAtMs }
          : {}),
      };
    });
  }

  public async listConferenceParticipants(
    options: ListParticipantsOptions,
  ): Promise<readonly ConferenceParticipant[]> {
    return this.runWithRetry('twilio.listConferenceParticipants', async () => {
      const conferenceSid = await this.resolveConferenceSid(options.conferenceSid);
      const participants = await this.sdk
        .conferences(conferenceSid)
        .participants.list();
      return participants.map((participant) => ({
        callSid: participant.callSid,
        to: participant.to ?? null,
      }));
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
    if (
      this.apiKeySid === undefined ||
      this.apiKeySid.length === 0 ||
      this.apiKeySecret === undefined ||
      this.apiKeySecret.length === 0 ||
      this.twimlAppSid === undefined ||
      this.twimlAppSid.length === 0
    ) {
      throw new ConfigError(
        'TWILIO_API_KEY, TWILIO_API_SECRET, and TWILIO_TWIML_APP_SID are required ' +
          'to mint a voice token',
      );
    }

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
    return executeWithRetry(operationName, () => fn(), this.retryPolicy);
  }
}
