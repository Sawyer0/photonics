import type { EndpointKind, SharedBlackboard } from '@swarm-voice/contracts';

export interface HandoffRequest {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly businessCallSid: string;
  readonly blackboard: SharedBlackboard;
  readonly escalationReason: string;
  readonly loadId?: string;
  readonly milestone?: string;
  readonly summary?: string;
  readonly dispatcherEndpoint?: string;
  readonly dispatcherEndpointKind?: EndpointKind;
}

export type HandoffAttemptResult =
  | { readonly attempted: true; readonly handoffId: string }
  | {
      readonly attempted: false;
      readonly reason:
        | 'NOT_CONFIGURED'
        | 'NO_LIVE_CALL'
        | 'ALREADY_ATTEMPTED'
        | 'REDIRECT_FAILED'
        | 'REDIRECT_UNCERTAIN';
      readonly handoffId?: string;
    };
