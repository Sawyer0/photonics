import {
  CallCheckpointSchema,
  CampaignSpecSchema,
  SharedBlackboardSchema,
  TERMINAL_CAMPAIGN_STATUSES,
  type CallCheckpoint,
  type CampaignStatus,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { toUtcIso, type Clock } from "../../infra/clock.js";
import type { DbClient } from "../../infra/db/client.js";
import type { CampaignRepo } from "../../infra/db/repositories/campaign.repo.js";
import type { CheckpointRepo } from "../../infra/db/repositories/checkpoint.repo.js";
import type { RoutingRepo } from "../../infra/db/repositories/routing.repo.js";

const RECENT_CALLBACK_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface CallbackHint {
  readonly contactName?: string;
  readonly referenceId?: string;
  readonly topic?: string;
}

export interface CallbackCandidateHint {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly targetName: string;
  readonly status: CampaignStatus;
  readonly goal: string;
}

export type CallbackRecoveryResult =
  | { readonly kind: "NONE"; readonly candidates: readonly [] }
  | {
      readonly kind: "AMBIGUOUS";
      readonly candidates: readonly CallbackCandidateHint[];
    }
  | {
      readonly kind: "CLOSED";
      readonly candidates: readonly CallbackCandidateHint[];
      readonly checkpoint: CallCheckpoint;
      readonly blackboard: SharedBlackboard;
    }
  | {
      readonly kind: "UNIQUE";
      readonly candidates: readonly CallbackCandidateHint[];
      readonly checkpoint: CallCheckpoint;
      readonly blackboard: SharedBlackboard;
    };

export interface CallbackRecoveryDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly campaignRepo: CampaignRepo;
  readonly checkpointRepo: CheckpointRepo;
  readonly routingRepo: RoutingRepo;
}

interface MatchedCallback {
  readonly hint: CallbackCandidateHint;
  readonly checkpoint: CallCheckpoint;
  readonly blackboard: SharedBlackboard;
}

function normalizeHintText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/gu, " ").trim();
}

function hintMatches(text: string | undefined, hint: string | undefined): boolean {
  if (text === undefined || hint === undefined) {
    return false;
  }
  const normalizedHint = normalizeHintText(hint);
  if (normalizedHint.length === 0) {
    return false;
  }
  return normalizeHintText(text).includes(normalizedHint);
}

function candidateMatches(
  hints: CallbackHint,
  data: {
    readonly goal: string;
    readonly targetName: string;
    readonly targetPhone: string;
    readonly checkpoint: CallCheckpoint;
  },
): boolean {
  const hasAnyHint =
    hints.contactName !== undefined ||
    hints.referenceId !== undefined ||
    hints.topic !== undefined;
  if (!hasAnyHint) {
    return true;
  }
  const anchor = data.checkpoint.resume_anchor;
  return (
    hintMatches(anchor?.contact_name, hints.contactName) ||
    hintMatches(anchor?.reference_id, hints.referenceId) ||
    hintMatches(data.targetName, hints.contactName) ||
    hintMatches(data.targetPhone, hints.referenceId) ||
    hintMatches(data.goal, hints.topic) ||
    hintMatches(anchor?.summary, hints.topic)
  );
}

/**
 * Recovers a callback by matching the inbound Twilio number and caller hints
 * against active campaigns and campaigns closed within the prior 24 hours.
 * It never selects a campaign by row order: multiple matches stay ambiguous.
 */
export class CallbackRecovery {
  private readonly deps: CallbackRecoveryDeps;

  public constructor(deps: CallbackRecoveryDeps) {
    this.deps = deps;
  }

  public async recover(params: {
    readonly twilioNumber: string;
    readonly callerNumber: string;
    readonly hints: CallbackHint;
  }): Promise<CallbackRecoveryResult> {
    const nowMs = this.deps.clock.nowMs();
    const nowIso = toUtcIso(nowMs);
    const recentCutoffMs = nowMs - RECENT_CALLBACK_WINDOW_MS;

    const hasAnyHint =
      params.hints.contactName !== undefined ||
      params.hints.referenceId !== undefined ||
      params.hints.topic !== undefined;

    const matches = await this.deps.db.transaction(async (tx) => {
      const routes = await this.deps.routingRepo.findRoutesByTwilioNumber(
        tx,
        params.twilioNumber,
        "voice",
      );
      const results: MatchedCallback[] = [];
      const seenTargets = new Set<string>();
      for (const route of routes) {
        if (
          route.route_role !== "COUNTERPARTY" ||
          route.expires_at <= nowIso ||
          seenTargets.has(route.target_call_id)
        ) {
          continue;
        }
        const campaignRow = await this.deps.campaignRepo.findById(
          tx,
          route.campaign_id,
        );
        const checkpointRow = await this.deps.checkpointRepo.findById(
          tx,
          route.target_call_id,
        );
        if (campaignRow === null || checkpointRow === null) {
          continue;
        }
        const blackboard = SharedBlackboardSchema.parse(
          JSON.parse(campaignRow.blackboard_json),
        );
        const isTerminal = TERMINAL_CAMPAIGN_STATUSES.includes(blackboard.status);
        const updatedMs = Date.parse(campaignRow.updated_at);
        if (isTerminal && (!Number.isFinite(updatedMs) || updatedMs < recentCutoffMs)) {
          continue;
        }
        // Without a hint or a matching caller number there is nothing that
        // verifies the caller, so never bind them to an active campaign.
        if (
          !isTerminal &&
          !hasAnyHint &&
          route.remote_endpoint !== params.callerNumber
        ) {
          continue;
        }
        const checkpoint = CallCheckpointSchema.parse(
          JSON.parse(checkpointRow.checkpoint_json),
        );
        const spec = CampaignSpecSchema.parse(JSON.parse(campaignRow.spec_json));
        if (
          !candidateMatches(params.hints, {
            goal: spec.goal,
            targetName: checkpoint.target_name,
            targetPhone: checkpoint.target_phone,
            checkpoint,
          })
        ) {
          continue;
        }
        seenTargets.add(route.target_call_id);
        results.push({
          hint: {
            campaignId: route.campaign_id,
            targetCallId: route.target_call_id,
            targetName: checkpoint.target_name,
            status: blackboard.status,
            goal: spec.goal,
          },
          checkpoint,
          blackboard,
        });
      }
      return results;
    });

    if (matches.length === 0) {
      return { kind: "NONE", candidates: [] };
    }
    if (matches.length > 1) {
      return {
        kind: "AMBIGUOUS",
        candidates: matches.map((match) => match.hint),
      };
    }
    const single = matches[0];
    if (single === undefined) {
      return { kind: "NONE", candidates: [] };
    }
    if (TERMINAL_CAMPAIGN_STATUSES.includes(single.blackboard.status)) {
      return {
        kind: "CLOSED",
        candidates: [single.hint],
        checkpoint: single.checkpoint,
        blackboard: single.blackboard,
      };
    }

    await this.deps.db.transaction((tx) =>
      this.deps.routingRepo.upsertRoute(tx, {
        twilio_number: params.twilioNumber,
        remote_endpoint: params.callerNumber,
        route_role: "COUNTERPARTY",
        route_kind: "voice",
        campaign_id: single.hint.campaignId,
        target_call_id: single.hint.targetCallId,
        expires_at: toUtcIso(nowMs + RECENT_CALLBACK_WINDOW_MS),
        created_at: nowIso,
      }),
    );

    return {
      kind: "UNIQUE",
      candidates: [single.hint],
      checkpoint: single.checkpoint,
      blackboard: single.blackboard,
    };
  }
}
