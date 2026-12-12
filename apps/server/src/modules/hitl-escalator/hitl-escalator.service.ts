import type { DbClient } from '../../infra/db/client.js';
import { UserEndpointRepo } from '../../infra/db/repositories/user-endpoint.repo.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import { HitlCallResolution } from './hitl-call-resolution.js';
import { HitlEscalationDialer } from './hitl-escalation-dialer.js';
import type {
  HitlEscalationRequest,
  HitlEscalationResult,
  HitlEscalatorOptions,
} from './hitl-escalator-contracts.js';
import { WhisperTransfer, type WhisperPayload } from './whisper-transfer.js';

/**
 * Facade over three focused collaborators: owner dialing, call resolution, and
 * broker whisper transfer.
 */
export class HitlEscalatorService {
  private readonly whisper: WhisperTransfer;
  private readonly dialer: HitlEscalationDialer;
  private readonly resolution: HitlCallResolution;
  private readonly db: DbClient;
  private readonly twilio: TwilioGateway;

  public constructor(options: HitlEscalatorOptions) {
    this.db = options.db;
    this.twilio = options.twilio;
    const ringTimeoutSec = options.ringTimeoutSec ?? 14;
    this.whisper = new WhisperTransfer({
      clock: options.clock,
      db: options.db,
      hitlRepo: options.hitlRepo,
      hitlDialRepo: options.hitlDialRepo,
      twilio: options.twilio,
      logger: options.logger,
      fromNumber: options.fromNumber,
      ringTimeoutSec,
    });
    this.dialer = new HitlEscalationDialer({
      clock: options.clock,
      db: options.db,
      hitlRepo: options.hitlRepo,
      timerRepo: options.timerRepo,
      twilio: options.twilio,
      coordinator: options.coordinator,
      logger: options.logger,
      fromNumber: options.fromNumber,
      twimlBaseUrl: options.twimlBaseUrl,
      statusCallbackUrl: options.statusCallbackUrl,
      ringTimeoutSec,
      whisper: this.whisper,
    });
    this.resolution = new HitlCallResolution({
      clock: options.clock,
      db: options.db,
      hitlRepo: options.hitlRepo,
      userEndpointRepo: options.userEndpointRepo ?? new UserEndpointRepo(),
      twilio: options.twilio,
      coordinator: options.coordinator,
      whisper: this.whisper,
      logger: options.logger,
      ringTimeoutSec,
    });
  }

  public escalate(
    request: HitlEscalationRequest,
  ): Promise<HitlEscalationResult> {
    return this.dialer.escalate(request);
  }

  public handleUserAnswered(
    campaignId: string,
    facts: Record<string, unknown>,
  ): Promise<void> {
    return this.resolution.handleUserAnswered(campaignId, facts);
  }

  public checkRingTimeout(campaignId: string): Promise<boolean> {
    return this.resolution.checkRingTimeout(campaignId);
  }

  public getQueuedQuestions(campaignId: string): Promise<readonly string[]> {
    return this.resolution.getQueuedQuestions(campaignId);
  }

  public getWhisperPayload(escalationId: string): Promise<WhisperPayload | undefined> {
    return this.whisper.getPayload(escalationId);
  }

  /**
   * Places the driver leg on conference hold once the AI transfer line has
   * finished playing, so the announcement is never masked by hold music.
   */
  public async holdWaitingLegForTransfer(
    campaignId: string,
    targetCallId: string,
  ): Promise<void> {
    const rows = await this.db.transaction((tx) =>
      tx.query<{ conference_name: string | null; twilio_call_sid: string | null }>(
        `SELECT conference_name, twilio_call_sid
         FROM call_checkpoints
         WHERE target_call_id = $1 AND campaign_id = $2`,
        [targetCallId, campaignId],
      ),
    );
    const row = rows[0];
    if (row?.conference_name && row.twilio_call_sid) {
      await this.twilio.setParticipantHold({
        conferenceSid: row.conference_name,
        callSid: row.twilio_call_sid,
        hold: true,
      });
    }
  }

  /** Broker accepted: returns the driver conference name to bridge into. */
  public async acceptWhisper(escalationId: string): Promise<string | undefined> {
    return this.whisper.accept(escalationId);
  }

  public async declineWhisper(escalationId: string): Promise<void> {
    await this.whisper.decline(escalationId);
  }
}
