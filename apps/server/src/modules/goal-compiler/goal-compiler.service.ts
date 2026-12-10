import {
  CampaignSpecSchema,
  CommitAuthoritySchema,
  FanInModeSchema,
  HardConstraintSchema,
  HitlPolicySchema,
  RankingRuleSchema,
  TargetSpecSchema,
  type CommitAuthority,
  type FanInMode,
  type CampaignSpec,
  type HitlPolicy,
  type TargetSpec,
} from '@swarm-voice/contracts';
import { z } from 'zod';
import type { LlmGateway } from '../../infra/llm/llm-gateway.js';
import type { PluginRegistry } from '../plugins/plugin-registry.js';
import { buildCompilerSystemPrompt, buildCompilerUserPrompt } from './compiler-prompt.js';

const LlmCompiledGoalSchema = z.object({
  hard_constraints: z.array(HardConstraintSchema),
  ranking_rules: z.array(RankingRuleSchema),
  stt_hints: z.array(z.string().min(1)).max(10).optional(),
});

export interface CompileGoalInput {
  readonly campaign_id: string;
  readonly plugin_id: string;
  readonly raw_goal: string;
  readonly targets: readonly TargetSpec[];
  readonly verified_user_facts?: Readonly<Record<string, unknown>>;
  readonly hitl_policy?: Partial<HitlPolicy>;
  readonly max_concurrency?: number;
  readonly stt_hints?: readonly string[];
  readonly fan_in_mode?: FanInMode;
  readonly commit_authority?: CommitAuthority;
  readonly fan_in_barrier_sec?: number;
}

export interface GoalCompilerOptions {
  readonly maxOutputTokens?: number;
  readonly timeoutMs?: number;
}

export class GoalCompilerService {
  private readonly llmGateway: LlmGateway;
  private readonly pluginRegistry: PluginRegistry;
  private readonly maxOutputTokens: number;
  private readonly timeoutMs: number;

  public constructor(
    llmGateway: LlmGateway,
    pluginRegistry: PluginRegistry,
    options: GoalCompilerOptions = {},
  ) {
    this.llmGateway = llmGateway;
    this.pluginRegistry = pluginRegistry;
    this.maxOutputTokens = options.maxOutputTokens ?? 1024;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  public async compile(
    input: CompileGoalInput,
    signal?: AbortSignal,
  ): Promise<CampaignSpec> {
    const plugin = this.pluginRegistry.require(input.plugin_id);
    const verifiedFacts: Record<string, unknown> = {
      ...(input.verified_user_facts ?? {}),
    };

    const pluginDefaults = plugin.compileGoal({
      goal: input.raw_goal,
      verified_user_facts: verifiedFacts,
    });

    const llmResult = await this.llmGateway.generateStructuredJson({
      systemPrompt: buildCompilerSystemPrompt(plugin),
      userPrompt: buildCompilerUserPrompt(input.raw_goal, verifiedFacts),
      schema: LlmCompiledGoalSchema,
      maxOutputTokens: this.maxOutputTokens,
      timeoutMs: this.timeoutMs,
      ...(signal !== undefined ? { signal } : {}),
    });

    const mergedHints = Array.from(
      new Set([
        ...(pluginDefaults.stt_hints ?? []),
        ...(llmResult.stt_hints ?? []),
        ...(input.stt_hints ?? []),
      ]),
    ).slice(0, 10);

    const parsedTargets = z.array(TargetSpecSchema).min(1).parse(input.targets);
    const parsedHitl = HitlPolicySchema.parse(input.hitl_policy ?? {});

    return CampaignSpecSchema.parse({
      campaign_id: input.campaign_id,
      plugin_id: plugin.id,
      goal: input.raw_goal,
      raw_goal: input.raw_goal,
      ...(mergedHints.length > 0 ? { stt_hints: mergedHints } : {}),
      hard_constraints:
        llmResult.hard_constraints.length > 0
          ? llmResult.hard_constraints
          : [...pluginDefaults.hard_constraints],
      ranking_rules:
        llmResult.ranking_rules.length > 0
          ? llmResult.ranking_rules
          : [...pluginDefaults.ranking_rules],
      hitl_policy: parsedHitl,
      targets: parsedTargets,
      ...(Object.keys(verifiedFacts).length > 0
        ? { verified_user_facts: verifiedFacts }
        : {}),
      ...(input.max_concurrency !== undefined
        ? { max_concurrency: input.max_concurrency }
        : {}),
      ...(input.fan_in_mode !== undefined
        ? { fan_in_mode: FanInModeSchema.parse(input.fan_in_mode) }
        : {}),
      ...(input.commit_authority !== undefined
        ? { commit_authority: CommitAuthoritySchema.parse(input.commit_authority) }
        : {}),
      ...(input.fan_in_barrier_sec !== undefined
        ? { fan_in_barrier_sec: input.fan_in_barrier_sec }
        : {}),
    });
  }
}
