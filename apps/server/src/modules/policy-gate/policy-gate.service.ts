import type { CampaignSpec } from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { DbTransaction } from '../../infra/db/client.js';
import type { SuppressionRepo } from '../../infra/db/repositories/suppression.repo.js';
import { PolicyViolationError } from '../../infra/errors.js';
import { isEmergencyNumber, matchBlockedGoal } from './blocklist-rules.js';
import { isWithinCallingWindow } from './calling-window.js';

export interface PolicyGateDependencies {
  readonly clock: Clock;
  readonly suppressionRepo: SuppressionRepo;
  readonly maxCampaignConcurrency?: number;
  readonly callingWindowStartHour?: number;
  readonly callingWindowEndHour?: number;
  readonly policyAllowlistNumbers?: readonly string[];
}

export class PolicyGateService {
  private readonly clock: Clock;
  private readonly suppressionRepo: SuppressionRepo;
  private readonly maxCampaignConcurrency: number;
  private readonly callingWindowStartHour: number;
  private readonly callingWindowEndHour: number;
  private readonly policyAllowlistNumbers: ReadonlySet<string>;

  public constructor(deps: PolicyGateDependencies) {
    this.clock = deps.clock;
    this.suppressionRepo = deps.suppressionRepo;
    this.maxCampaignConcurrency = deps.maxCampaignConcurrency ?? 10;
    this.callingWindowStartHour = deps.callingWindowStartHour ?? 8;
    this.callingWindowEndHour = deps.callingWindowEndHour ?? 21;
    this.policyAllowlistNumbers = new Set(deps.policyAllowlistNumbers ?? []);
  }

  public async validateCampaign(tx: DbTransaction, spec: CampaignSpec): Promise<void> {
    const blockedGoal = matchBlockedGoal(spec.goal);
    if (blockedGoal !== null) {
      throw new PolicyViolationError(blockedGoal.reason, {
        rule_code: blockedGoal.code,
        campaign_id: spec.campaign_id,
      });
    }

    if (spec.max_concurrency > this.maxCampaignConcurrency) {
      const message =
        `Requested max_concurrency (${spec.max_concurrency}) exceeds cap ` +
        `(${this.maxCampaignConcurrency})`;
      throw new PolicyViolationError(
        message,
        {
          requested: spec.max_concurrency,
          cap: this.maxCampaignConcurrency,
        },
      );
    }

    for (const target of spec.targets) {
      if (isEmergencyNumber(target.phone)) {
        throw new PolicyViolationError(`Emergency number blocked: ${target.phone}`, {
          target_id: target.id,
          phone: target.phone,
        });
      }

      const suppressed = await this.suppressionRepo.isSuppressed(tx, target.phone);
      if (suppressed) {
        throw new PolicyViolationError(`Target phone is suppressed: ${target.phone}`, {
          target_id: target.id,
          phone: target.phone,
        });
      }

      const isExemptFromCallingWindow =
        target.phone.startsWith('client:') || this.policyAllowlistNumbers.has(target.phone);
      if (isExemptFromCallingWindow) {
        continue;
      }

      const withinWindow = isWithinCallingWindow(this.clock, target.phone, target.timezone, {
        startHour: this.callingWindowStartHour,
        endHour: this.callingWindowEndHour,
      });
      if (!withinWindow) {
        throw new PolicyViolationError(
          `Target ${target.id} is outside the allowed calling window`,
          {
            target_id: target.id,
            phone: target.phone,
            timezone: target.timezone,
          },
        );
      }
    }
  }
}
