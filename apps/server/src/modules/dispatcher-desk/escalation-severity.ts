import type { EscalationSeverity } from "@swarm-voice/contracts";

/** Reason families the desk knows how to rank. */
export type EscalationReasonCategory =
  | "BREAKDOWN"
  | "ACCIDENT"
  | "INJURY"
  | "BROKER_DISPUTE"
  | "PAPERWORK"
  | "OTHER";

/** Equipment and safety are RED; commercial and paperwork are AMBER. */
export const SEVERITY_BY_CATEGORY: Readonly<
  Record<EscalationReasonCategory, EscalationSeverity>
> = {
  BREAKDOWN: "RED",
  ACCIDENT: "RED",
  INJURY: "RED",
  BROKER_DISPUTE: "AMBER",
  PAPERWORK: "AMBER",
  OTHER: "AMBER",
};

const CATEGORY_BY_REASON: Readonly<Record<string, EscalationReasonCategory>> = {
  breakdown: "BREAKDOWN",
  accident: "ACCIDENT",
  injury: "INJURY",
  broker_dispute: "BROKER_DISPUTE",
  paperwork: "PAPERWORK",
  other: "OTHER",
};

/** Unknown free-text reasons are commercial by default, never dropped. */
export function classifyEscalationReason(reason: string): EscalationReasonCategory {
  const key = reason.trim().toLowerCase().replace(/[\s-]+/gu, "_");
  return CATEGORY_BY_REASON[key] ?? "OTHER";
}

export function severityForReason(reason: string): EscalationSeverity {
  return SEVERITY_BY_CATEGORY[classifyEscalationReason(reason)];
}
