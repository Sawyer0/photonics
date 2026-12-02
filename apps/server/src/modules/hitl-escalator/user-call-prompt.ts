export interface UserCallPromptOptions {
  readonly questions: readonly string[];
  readonly campaignGoal?: string;
  readonly maxDurationSec?: number;
}

/**
 * Builds a concise ConversationRelay prompt for the 10-second user HITL call.
 */
export function buildUserCallPrompt(options: UserCallPromptOptions): string {
  const maxDuration = options.maxDurationSec ?? 10;
  const questionList = options.questions
    .map((q, index) => `${String(index + 1)}. ${q.trim()}`)
    .join('\n');

  const goalLine = options.campaignGoal
    ? `Campaign context: ${options.campaignGoal.trim()}\n`
    : '';

  return [
    `You are calling the user on behalf of their active voice swarm.`,
    `Keep the entire interaction under ${String(maxDuration)} seconds.`,
    goalLine,
    `Ask the following question(s) concisely, confirm the answer, and say goodbye:`,
    questionList,
  ]
    .filter((line) => line.length > 0)
    .join('\n');
}
