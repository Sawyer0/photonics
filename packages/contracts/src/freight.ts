import { z } from 'zod';

/** Milestones a freight check-call campaign can be launched for. */
export const FreightMilestoneSchema = z.enum([
  'pre_pickup',
  'at_pickup',
  'in_transit',
  'at_delivery',
]);
export type FreightMilestone = z.infer<typeof FreightMilestoneSchema>;

/** Overall load health surfaced on the dispatch board. */
export const LoadStatusSchema = z.enum(['GREEN', 'YELLOW', 'RED']);
export type LoadStatus = z.infer<typeof LoadStatusSchema>;

/**
 * Structured load facts captured from a driver check-call.
 *
 * Every field is optional because facts are reported incrementally; the
 * coordinator projects the latest non-null value per key.
 */
export const FreightFactsSchema = z.object({
  milestone: FreightMilestoneSchema.optional(),
  current_city: z.string().min(1).optional(),
  eta_iso: z.string().datetime({ offset: true }).optional(),
  bol_number: z.string().min(1).optional(),
  seal_status: z.string().min(1).optional(),
  load_status: LoadStatusSchema.optional(),
  escalation_reason: z.string().min(1).optional(),
});
export type FreightFacts = z.infer<typeof FreightFactsSchema>;

/** Fact keys the freight plugin and call actor share. */
export const FREIGHT_FACT_KEYS = [
  'milestone',
  'current_city',
  'eta_iso',
  'bol_number',
  'seal_status',
  'load_status',
  'escalation_reason',
] as const;
export type FreightFactKey = (typeof FREIGHT_FACT_KEYS)[number];

/** Commercial or safety exceptions that force a RED escalation. */
export const FreightExceptionCategorySchema = z.enum([
  'breakdown',
  'rate_change',
  'detention',
  'route_change',
  'rejected_load',
]);
export type FreightExceptionCategory = z.infer<
  typeof FreightExceptionCategorySchema
>;
