import type {
  HitlDialRepo,
  WhisperContextRow,
} from '../../src/infra/db/repositories/hitl-dial.repo.js';

export interface InMemoryHitlDialState {
  readonly hitlDialRepo: HitlDialRepo;
  readonly userEndpointLeases: Map<
    string,
    { escalation_id: string; campaign_id: string; expires_at: string }
  >;
  readonly whisperContexts: Map<string, WhisperContextRow>;
}

/** In-memory stand-in for the durable owner-dial lease and whisper context. */
export function createInMemoryHitlDialRepo(): InMemoryHitlDialState {
  const userEndpointLeases = new Map<
    string,
    { escalation_id: string; campaign_id: string; expires_at: string }
  >();
  const whisperContexts = new Map<string, WhisperContextRow>();

  const hitlDialRepo: HitlDialRepo = {
    claimUserEndpointLease: async (_tx, params) => {
      const existing = userEndpointLeases.get(params.userEndpoint);
      if (
        existing !== undefined
        && Date.parse(existing.expires_at) > Date.parse(params.nowIso)
      ) {
        return false;
      }
      userEndpointLeases.set(params.userEndpoint, {
        escalation_id: params.escalationId,
        campaign_id: params.campaignId,
        expires_at: params.expiresAt,
      });
      return true;
    },
    releaseUserEndpointLease: async (_tx, params) => {
      const existing = userEndpointLeases.get(params.userEndpoint);
      if (existing?.escalation_id === params.escalationId) {
        userEndpointLeases.delete(params.userEndpoint);
        return true;
      }
      return false;
    },
    releaseUserEndpointLeaseByCampaign: async (_tx, campaignId) => {
      for (const [phone, lease] of userEndpointLeases) {
        if (lease.campaign_id === campaignId) {
          userEndpointLeases.delete(phone);
        }
      }
    },
    saveWhisperContext: async (_tx, params) => {
      const existing = whisperContexts.get(params.escalationId);
      whisperContexts.set(params.escalationId, {
        escalation_id: params.escalationId,
        campaign_id: params.campaignId,
        target_call_id: params.targetCallId,
        conference_sid: params.conferenceSid,
        business_call_sid: params.businessCallSid,
        user_endpoint: params.userEndpoint,
        driver_name: params.driverName,
        load_id: params.loadId ?? null,
        reason: params.reason,
        user_call_sid: existing?.user_call_sid ?? null,
        sms_fallback: params.smsFallback ? 1 : 0,
        created_at: existing?.created_at ?? params.nowIso,
        updated_at: params.nowIso,
      });
    },
    attachWhisperUserCallSid: async (_tx, params) => {
      const existing = whisperContexts.get(params.escalationId);
      if (existing !== undefined) {
        whisperContexts.set(params.escalationId, {
          ...existing,
          user_call_sid: params.callSid,
          updated_at: params.nowIso,
        });
      }
    },
    findWhisperContext: async (_tx, escalationId) =>
      whisperContexts.get(escalationId) ?? null,
    deleteWhisperContext: async (_tx, escalationId) => {
      whisperContexts.delete(escalationId);
    },
  };

  return { hitlDialRepo, userEndpointLeases, whisperContexts };
}
