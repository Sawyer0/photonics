import type {
  HitlDialRepo,
  WhisperContextRow,
} from '../../src/infra/db/repositories/hitl-dial.repo.js';

export interface InMemoryHitlDialState {
  readonly hitlDialRepo: HitlDialRepo;
  readonly userPhoneLeases: Map<
    string,
    { escalation_id: string; campaign_id: string; expires_at: string }
  >;
  readonly whisperContexts: Map<string, WhisperContextRow>;
}

/** In-memory stand-in for the durable owner-dial lease and whisper context. */
export function createInMemoryHitlDialRepo(): InMemoryHitlDialState {
  const userPhoneLeases = new Map<
    string,
    { escalation_id: string; campaign_id: string; expires_at: string }
  >();
  const whisperContexts = new Map<string, WhisperContextRow>();

  const hitlDialRepo: HitlDialRepo = {
    claimUserPhoneLease: async (_tx, params) => {
      const existing = userPhoneLeases.get(params.userPhone);
      if (
        existing !== undefined
        && Date.parse(existing.expires_at) > Date.parse(params.nowIso)
      ) {
        return false;
      }
      userPhoneLeases.set(params.userPhone, {
        escalation_id: params.escalationId,
        campaign_id: params.campaignId,
        expires_at: params.expiresAt,
      });
      return true;
    },
    releaseUserPhoneLease: async (_tx, params) => {
      const existing = userPhoneLeases.get(params.userPhone);
      if (existing?.escalation_id === params.escalationId) {
        userPhoneLeases.delete(params.userPhone);
        return true;
      }
      return false;
    },
    releaseUserPhoneLeaseByCampaign: async (_tx, campaignId) => {
      for (const [phone, lease] of userPhoneLeases) {
        if (lease.campaign_id === campaignId) {
          userPhoneLeases.delete(phone);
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
        user_phone: params.userPhone,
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

  return { hitlDialRepo, userPhoneLeases, whisperContexts };
}
