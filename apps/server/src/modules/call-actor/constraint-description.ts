import type { HardConstraint } from '@swarm-voice/contracts';

/** Renders a hard constraint as one line for the call-actor prompt. */
export function describeHardConstraint(constraint: HardConstraint): string {
  const unit = constraint.unit === undefined ? '' : ` ${constraint.unit}`;
  const value = Array.isArray(constraint.value)
    ? constraint.value.join(', ')
    : String(constraint.value);
  return `${constraint.field} ${constraint.operator} ${value}${unit}`;
}
