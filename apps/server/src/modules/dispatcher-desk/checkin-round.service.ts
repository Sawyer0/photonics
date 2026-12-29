import { randomUUID } from 'node:crypto';
import {
  CampaignSpecSchema,
  HitlPolicySchema,
  TargetSpecSchema,
  type CallStatus,
  type CheckinRound,
  type CheckinRoundTarget,
  type FreightMilestone,
} from '@swarm-voice/contracts';
import { z } from 'zod';
import type { Clock } from '../../infra/clock.js';
import type { DbClient, DbTransaction } from '../../infra/db/client.js';
import { InvalidTransitionError } from '../../infra/errors.js';
import { toUtcIso } from '../../infra/clock.js';
import type { DriverRepo, DriverRecord } from '../../infra/db/repositories/driver.repo.js';
import type { CheckinRoundRepo } from '../../infra/db/repositories/checkin-round.repo.js';
import type { SwarmCoordinator } from '../coordinator/swarm-coordinator.js';
import type { GoalCompilerService } from '../goal-compiler/goal-compiler.service.js';
import { FreightSwarmPlugin } from '../plugins/presets/freight-swarm.plugin.js';
import type { PolicyGateService } from '../policy-gate/policy-gate.service.js';
import type { Logger } from '../../infra/logger.js';

export const DEFAULT_ROUND_MILESTONE: FreightMilestone = 'in_transit';
export const ROUND_ETA_HORIZON_MS = 2 * 60 * 60 * 1000;
const ORPHAN_ROUND_GRACE_MS = 2 * 60 * 1000;
export const TERMINAL_CALL_STATUSES: readonly CallStatus[] = [
  'COMPLETED',
  'DECLINED',
  'FAILED',
  'ABORTED',
  'CALLBACK_SCHEDULED',
];

export interface CheckinRoundServiceDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly roundRepo: CheckinRoundRepo;
  readonly driverRepo: DriverRepo;
  readonly coordinator: SwarmCoordinator;
  readonly goalCompiler?: GoalCompilerService;
  readonly policyGate: PolicyGateService;
  readonly fromNumber: string;
  readonly logger: Logger;
}

export interface StartRoundResult {
  readonly round: CheckinRound;
  readonly alreadyActive: boolean;
}

export function deriveLoadId(driver: DriverRecord): string {
  if (driver.load_id !== null && driver.load_id.trim().length > 0) {
    return driver.load_id;
  }
  const digits = driver.phone_e164.replace(/\D/gu, '');
  return `LD-${digits.slice(-4)}`;
}

export function buildRoundTarget(
  driver: DriverRecord,
  params: {
    readonly milestone: FreightMilestone;
    readonly scheduledEtaIso: string;
    readonly shipperPhone: string;
  },
): {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly metadata: {
    readonly load_id: string;
    readonly milestone: FreightMilestone;
    readonly shipper_phone: string;
    readonly scheduled_eta: string;
  };
} {
  return {
    id: `target_${driver.id}`,
    name: driver.display_name,
    phone: driver.phone_e164,
    metadata: {
      load_id: deriveLoadId(driver),
      milestone: params.milestone,
      shipper_phone: params.shipperPhone,
      scheduled_eta: params.scheduledEtaIso,
    },
  };
}

function buildRoundGoal(milestone: FreightMilestone): string {
  return `Run a freight ${milestone.replace(/_/gu, ' ')} check-in for each driver on the roster.`;
}

function isTerminal(status: CallStatus): boolean {
  return (TERMINAL_CALL_STATUSES as readonly string[]).includes(status);
}

interface RoundRow {
  readonly id: string;
  readonly campaign_id: string;
  readonly milestone: FreightMilestone;
  readonly created_at: string;
}

export class CheckinRoundService {
  private readonly deps: CheckinRoundServiceDeps;

  public constructor(deps: CheckinRoundServiceDeps) {
    this.deps = deps;
  }

  public async startRound(input: {
    milestone?: FreightMilestone;
    driverIds?: readonly string[];
  }): Promise<StartRoundResult> {
    const milestone = input.milestone ?? DEFAULT_ROUND_MILESTONE;
    const nowMs = this.deps.clock.nowMs();
    const nowIso = toUtcIso(nowMs);

    const reserved = await this.deps.db.transaction(async (tx) => {
      const latest = await this.deps.roundRepo.findLatest(tx);
      if (latest !== null) {
        const active = await this.isRoundActive(tx, latest, nowMs);
        if (active) {
          return { kind: 'active' as const, round: latest };
        }
      }
      const allDrivers = await this.deps.driverRepo.listAll(tx);
      const selectedIdSet = input.driverIds !== undefined ? new Set(input.driverIds) : null;
      const drivers =
        selectedIdSet !== null
          ? allDrivers.filter((driver) => selectedIdSet.has(driver.id))
          : allDrivers;
      if (drivers.length === 0) {
        const message =
          selectedIdSet !== null
            ? 'No selected drivers matched the roster'
            : 'No drivers on the roster to call';
        throw new InvalidTransitionError(message, {});
      }
      const roundId = `round_${randomUUID()}`;
      const campaignId = `cmp_${randomUUID()}`;
      await this.deps.roundRepo.insert(tx, {
        id: roundId,
        campaignId,
        milestone,
        createdAt: nowIso,
      });
      return { kind: 'created' as const, roundId, campaignId, drivers };
    });

    if (reserved.kind === 'active') {
      const active = await this.readRound(reserved.round.id, reserved.round.campaign_id, reserved.round.milestone, reserved.round.created_at);
      return { round: active, alreadyActive: true };
    }

    const scheduledEtaIso = toUtcIso(this.deps.clock.nowMs() + ROUND_ETA_HORIZON_MS);
    const targets = reserved.drivers.map((driver) =>
      buildRoundTarget(driver, {
        milestone,
        scheduledEtaIso,
        shipperPhone: this.deps.fromNumber,
      }),
    );

    try {
      const rawGoal = buildRoundGoal(milestone);
      const plugin = new FreightSwarmPlugin();
      const defaults = plugin.compileGoal({ goal: rawGoal, verified_user_facts: {} });
      const spec = CampaignSpecSchema.parse({
        campaign_id: reserved.campaignId,
        plugin_id: plugin.id,
        goal: rawGoal,
        raw_goal: rawGoal,
        ...(defaults.stt_hints !== undefined && defaults.stt_hints.length > 0
          ? { stt_hints: [...defaults.stt_hints].slice(0, 10) }
          : {}),
        hard_constraints: [...defaults.hard_constraints],
        ranking_rules: [...defaults.ranking_rules],
        hitl_policy: HitlPolicySchema.parse({ sms_fallback: false }),
        targets: z.array(TargetSpecSchema).min(1).parse(targets),
      });
      await this.deps.db.transaction(async (tx) => {
        await this.deps.policyGate.validateCampaign(tx, spec);
      });
      await this.deps.coordinator.createCampaign(spec, reserved.roundId);
    } catch (error) {
      // Compensate: remove reserved round row so a future start is not blocked.
      try {
        await this.deps.db.transaction(async (tx) => {
          await tx.execute('DELETE FROM checkin_rounds WHERE id = $1', [reserved.roundId]);
        });
      } catch (cleanupError: unknown) {
        this.deps.logger.error(
          { err: cleanupError, event: 'checkin_round_compensation_failed', round_id: reserved.roundId, campaign_id: reserved.campaignId },
          'Failed to compensate round reservation after start failure',
        );
      }
      throw error;
    }

    const round = await this.readRound(reserved.roundId, reserved.campaignId, milestone, nowIso);
    return { round, alreadyActive: false };
  }

  public async getActiveRound(): Promise<CheckinRound | null> {
    const latest = await this.deps.db.transaction((tx) => this.deps.roundRepo.findLatest(tx));
    if (latest === null) {
      return null;
    }
    const active = await this.deps.db.transaction((tx) =>
      this.isRoundActive(tx, latest, this.deps.clock.nowMs()),
    );
    if (!active) {
      return null;
    }
    return this.readRound(latest.id, latest.campaign_id, latest.milestone, latest.created_at);
  }

  private async isRoundActive(executor: DbTransaction, round: RoundRow, nowMs: number): Promise<boolean> {
    const rows = await executor.query<{ status: CallStatus }>(
      'SELECT status FROM call_checkpoints WHERE campaign_id = $1',
      [round.campaign_id],
    );
    if (rows.length === 0) {
      // No checkpoints yet: treat as active only within grace window (prevents double-start race,
      // but allows recovery from orphaned round if campaign creation failed).
      const createdMs = Date.parse(round.created_at);
      if (Number.isNaN(createdMs)) return false;
      return nowMs - createdMs <= ORPHAN_ROUND_GRACE_MS;
    }
    return rows.some((row) => !isTerminal(row.status));
  }

  private async readRound(
    roundId: string,
    campaignId: string,
    milestone: FreightMilestone,
    createdAt: string,
  ): Promise<CheckinRound> {
    const [checkpoints, drivers] = await Promise.all([
      this.deps.coordinator.listCallCheckpoints(campaignId),
      this.deps.db.transaction((tx) => this.deps.driverRepo.listAll(tx)),
    ]);
    return this.buildRound(roundId, campaignId, milestone, createdAt, drivers, checkpoints);
  }

  private buildRound(
    roundId: string,
    campaignId: string,
    milestone: FreightMilestone,
    createdAt: string,
    drivers: readonly DriverRecord[],
    checkpoints: readonly { target_id: string; target_call_id: string; status: CallStatus }[],
  ): CheckinRound {
    const byTargetId = new Map(checkpoints.map((cp) => [cp.target_id, cp]));
    const selectedDrivers =
      checkpoints.length > 0
        ? drivers.filter((driver) => byTargetId.has(`target_${driver.id}`))
        : [];
    const targets: CheckinRoundTarget[] = selectedDrivers.map((driver) => {
      const targetId = `target_${driver.id}`;
      const cp = byTargetId.get(targetId);
      return {
        driver_id: driver.id,
        driver_name: driver.display_name,
        phone_e164: driver.phone_e164,
        target_call_id: cp?.target_call_id ?? `${campaignId}:${targetId}`,
        call_status: cp?.status ?? 'QUEUED',
      };
    });
    return { id: roundId, campaign_id: campaignId, milestone, created_at: createdAt, targets };
  }
}
