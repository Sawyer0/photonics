import type { CampaignRepo } from "../../infra/db/repositories/campaign.repo.js";
import type { DbClient } from "../../infra/db/client.js";
import { campaignPinDigestsMatch } from "../../infra/security/campaign-pin.js";

const MAX_FAILED_ATTEMPTS = 3;
const MAX_CAS_ATTEMPTS = 4;

export interface PinVerificationResult {
  readonly verified: boolean;
  readonly locked: boolean;
}

type PinCoordinatorDeps = {
  readonly db: DbClient;
  readonly campaignRepo: CampaignRepo;
};

/**
 * Verifies campaign PIN digests without persisting plaintext. Failed attempts
 * are counted with a compare-and-set update so concurrent wrong PINs cannot
 * bypass the three-attempt lockout.
 */
export class PinCoordinator {
  private readonly deps: PinCoordinatorDeps;

  public constructor(deps: PinCoordinatorDeps) {
    this.deps = deps;
  }

  public async verifyDigest(
    campaignId: string,
    pinDigest: string,
  ): Promise<PinVerificationResult> {
    return this.deps.db.transaction(async (tx) => {
      for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
        const state = await this.deps.campaignRepo.findPinState(tx, campaignId);
        if (state === null || state.pinHash === null) {
          return { verified: false, locked: false };
        }
        if (state.failedAttempts >= MAX_FAILED_ATTEMPTS) {
          return { verified: false, locked: true };
        }
        if (campaignPinDigestsMatch(state.pinHash, pinDigest)) {
          await this.deps.campaignRepo.resetPinAttempts(
            tx,
            campaignId,
            state.pinHash,
          );
          return { verified: true, locked: false };
        }
        const recorded = await this.deps.campaignRepo.recordPinFailure(tx, {
          campaignId,
          expectedAttempts: state.failedAttempts,
        });
        if (recorded) {
          return {
            verified: false,
            locked: state.failedAttempts + 1 >= MAX_FAILED_ATTEMPTS,
          };
        }
      }
      const finalState = await this.deps.campaignRepo.findPinState(
        tx,
        campaignId,
      );
      return {
        verified: false,
        locked: (finalState?.failedAttempts ?? 0) >= MAX_FAILED_ATTEMPTS,
      };
    });
  }
}
