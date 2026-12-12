import type { CoordinatorEvent } from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import type { HitlRepo } from '../../infra/db/repositories/hitl.repo.js';
import type { HitlDialRepo } from '../../infra/db/repositories/hitl-dial.repo.js';
import type { TimerRepo } from '../../infra/db/repositories/timer.repo.js';
import type { UserEndpointRepo } from '../../infra/db/repositories/user-endpoint.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';

export interface HitlCoordinatorPort {
  emitEvent(event: CoordinatorEvent): Promise<void>;
  applyVerifiedUserFacts(campaignId: string, facts: Record<string, unknown>): Promise<void>;
  checkpointAwaitingUserInfo(params: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly missingFactKeys: readonly string[];
  }): Promise<void>;
}

export interface HitlEscalationRequest {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly conferenceSid: string;
  readonly businessCallSid: string;
  readonly missingFactKeys: readonly string[];
  readonly questionForUser: string;
  readonly userEndpoint: string | null;
  readonly allowHoldAndCallUser: boolean;
  /** When false, no HITL SMS is sent (busy, decline, or timeout). */
  readonly smsFallback?: boolean;
  /** Dials the broker whisper `<Gather>` flow instead of `/twiml/hitl`. */
  readonly warmTransfer?: boolean;
  readonly driverName?: string;
  readonly loadId?: string;
}

export interface HitlEscalationResult {
  readonly escalationId: string;
  readonly factKeyHash: string;
  readonly status:
    | 'DIALING_USER'
    | 'COALESCED_TO_ACTIVE_DIAL'
    | 'AWAITING_USER_INFO'
    | 'BUSY_SMS_FALLBACK';
  readonly coalesced: boolean;
  readonly dialInitiated: boolean;
}

export interface HitlEscalatorOptions {
  readonly clock: Clock;
  readonly db: DbClient;
  readonly hitlRepo: HitlRepo;
  readonly hitlDialRepo: HitlDialRepo;
  readonly userEndpointRepo?: UserEndpointRepo;
  readonly timerRepo: TimerRepo;
  readonly twilio: TwilioGateway;
  readonly coordinator: HitlCoordinatorPort;
  readonly logger: Logger;
  readonly fromNumber: string;
  readonly twimlBaseUrl: string;
  readonly statusCallbackUrl: string;
  readonly ringTimeoutSec?: number;
}
