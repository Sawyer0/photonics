import type { Logger } from '../../infra/logger.js';
import type { CallSnapshot, TwilioGateway } from '../../infra/twilio/twilio-gateway.js';

export type RedirectReconciliation = 'PROVEN_NOT_REDIRECTED' | 'UNCERTAIN';

export interface ReconcileRedirectParams {
  readonly twilio: TwilioGateway;
  readonly logger: Logger;
  readonly callSid: string;
  readonly attemptStartedMs: number;
}

/** A call in one of these states cannot have accepted a new redirect. */
const TERMINAL_CALL_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'canceled',
  'failed',
  'busy',
  'no-answer',
]);

/**
 * Decides whether a failed redirect provably did not land. Anything ambiguous
 * is UNCERTAIN and must be resolved by the dispatcher callback, never by a
 * blind release: ringing the dispatcher twice is worse than waiting.
 */
export async function reconcileRedirect(
  params: ReconcileRedirectParams,
): Promise<RedirectReconciliation> {
  const fetchCall = params.twilio.fetchCall;
  if (fetchCall === undefined) {
    params.logger.warn(
      { event: 'handoff_reconcile_unavailable', call_sid: params.callSid },
      'Twilio gateway cannot reconcile the call; keeping the handoff uncertain',
    );
    return 'UNCERTAIN';
  }
  let snapshot: CallSnapshot;
  try {
    snapshot = await fetchCall.call(params.twilio, params.callSid);
  } catch (error: unknown) {
    params.logger.warn(
      { event: 'handoff_reconcile_failed', call_sid: params.callSid, err: error },
      'Could not read the call; keeping the handoff uncertain',
    );
    return 'UNCERTAIN';
  }
  if (TERMINAL_CALL_STATUSES.has(snapshot.status)) {
    return 'PROVEN_NOT_REDIRECTED';
  }
  if (
    snapshot.updatedAtMs !== undefined
    && snapshot.updatedAtMs <= params.attemptStartedMs
  ) {
    return 'PROVEN_NOT_REDIRECTED';
  }
  params.logger.warn(
    {
      event: 'handoff_reconcile_uncertain',
      call_sid: params.callSid,
      call_status: snapshot.status,
    },
    'Redirect may have landed; keeping the handoff uncertain',
  );
  return 'UNCERTAIN';
}
