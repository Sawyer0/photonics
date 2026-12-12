import { escapeXml } from '../../infra/twilio/twiml-builder.js';
import type { HandoffPayload } from './handoff-payload.js';

export interface StudioHandoffRedirectOptions {
  readonly accountSid: string;
  readonly flowSid: string;
  readonly payload: HandoffPayload;
  readonly dispatcherEndpoint?: string;
  readonly tacVoiceDomain?: string;
}

/**
 * Redirects the live business call into the Studio Flow webhook. Studio treats
 * the request like a Voice-triggered execution; the query string is the
 * handoff context contract consumed by the Flow's Liquid variables.
 */
export function buildStudioHandoffRedirect(
  options: StudioHandoffRedirectOptions,
): string {
  const params = new URLSearchParams({
    handoff_id: options.payload.handoffId,
    campaign_id: options.payload.campaignId,
    target_call_id: options.payload.targetCallId,
    load_status: options.payload.loadStatus,
    milestone: options.payload.milestone,
    escalation_reason: options.payload.escalationReason,
    summary: options.payload.summary,
    mode: options.payload.mode,
    dispatcher_endpoint_kind: options.payload.dispatcherEndpointKind,
  });
  if (options.payload.loadId !== null) {
    params.set('load_id', options.payload.loadId);
  }
  if (options.payload.dispatcherSipDomain !== null) {
    params.set('dispatcher_sip_domain', options.payload.dispatcherSipDomain);
  }
  if (options.dispatcherEndpoint !== undefined) {
    params.set('dispatcher_endpoint', options.dispatcherEndpoint);
  }
  if (options.tacVoiceDomain !== undefined) {
    params.set('tac_voice_domain', options.tacVoiceDomain);
  }
  const url =
    `https://webhooks.twilio.com/v1/Accounts/${encodeURIComponent(options.accountSid)}` +
    `/Flows/${encodeURIComponent(options.flowSid)}?${params.toString()}`;
  return `<Response><Redirect method="POST">${escapeXml(url)}</Redirect></Response>`;
}
