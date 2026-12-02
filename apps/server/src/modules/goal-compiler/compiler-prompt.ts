import type { SwarmPlugin } from '@swarm-voice/contracts';

export function buildCompilerSystemPrompt(plugin?: SwarmPlugin): string {
  const pluginContext =
    plugin !== undefined
      ? `Active plugin: ${plugin.id} (${plugin.name}) - ${plugin.description}.`
      : 'No specific plugin selected.';

  return [
    'You are a strict goal compiler for an outbound voice-agent swarm.',
    pluginContext,
    'Convert the user goal into structured hard_constraints, ranking_rules, ' +
      'and up to 10 stt_hints.',
    'Keep stt_hints concise domain terms or proper nouns useful for speech recognition.',
    'Return ONLY valid JSON matching the requested schema.',
  ].join(' ');
}

export function buildCompilerUserPrompt(
  rawGoal: string,
  verifiedUserFacts: Readonly<Record<string, unknown>>,
): string {
  return JSON.stringify({
    raw_goal: rawGoal,
    verified_user_facts: verifiedUserFacts,
  });
}
