import {
  FreightMilestoneSchema,
  type CampaignSpec,
  type FreightMilestone,
} from '@swarm-voice/contracts';

const MILESTONE_SCRIPTS: Readonly<Record<FreightMilestone, string>> = {
  pre_pickup:
    'MILESTONE pre_pickup: Confirm the driver is en route to the shipper, ' +
    'ask for the expected pickup time, and capture any delay reason.',
  at_pickup:
    'MILESTONE at_pickup: Confirm the driver is at the shipper dock, ask ' +
    'whether the trailer is loaded, and capture the BOL number and seal status.',
  in_transit:
    'MILESTONE in_transit: Ask for the current city, the ETA, and any ' +
    'exception such as breakdown, detention, or a route or rate change.',
  at_delivery:
    'MILESTONE at_delivery: Confirm arrival at the receiver, ask for the POD ' +
    'status, whether the seal is intact, and any detention at the dock.',
};

export function buildFreightMilestoneScript(milestone: FreightMilestone): string {
  return MILESTONE_SCRIPTS[milestone];
}

/** Resolves the milestone from a target's metadata, if present and valid. */
export function resolveFreightMilestone(
  spec: CampaignSpec,
  targetId?: string,
): FreightMilestone | undefined {
  const ordered = targetId === undefined
    ? spec.targets
    : [
        ...spec.targets.filter((target) => target.id === targetId),
        ...spec.targets.filter((target) => target.id !== targetId),
      ];
  for (const target of ordered) {
    const raw = target.metadata?.['milestone'];
    const parsed = FreightMilestoneSchema.safeParse(raw);
    if (parsed.success) {
      return parsed.data;
    }
  }
  return undefined;
}
