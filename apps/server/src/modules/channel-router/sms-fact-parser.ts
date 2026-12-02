import { z } from 'zod';
import type { LlmGateway } from '../../infra/llm/llm-gateway.js';
import type { Logger } from '../../infra/logger.js';

const parsedFactsSchema = z.object({
  facts: z.record(z.string().min(1), z.string().min(1)),
});

export interface SmsFactParserOptions {
  readonly llmGateway?: LlmGateway;
  readonly logger: Logger;
  readonly timeoutMs?: number;
}

export class SmsFactParser {
  private readonly llmGateway: LlmGateway | undefined;
  private readonly logger: Logger;
  private readonly timeoutMs: number;

  public constructor(options: SmsFactParserOptions) {
    this.llmGateway = options.llmGateway;
    this.logger = options.logger;
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  public async parseReply(
    body: string,
    expectedKeys: readonly string[],
  ): Promise<Record<string, string>> {
    const trimmed = body.trim();
    if (trimmed.length === 0) {
      return {};
    }

    if (this.llmGateway !== undefined) {
      try {
        const result = await this.llmGateway.generateStructuredJson({
          systemPrompt:
            'Extract key-value facts from the user SMS reply. ' +
            'Return JSON with a "facts" object mapping fact keys to string values. ' +
            `Expected keys if applicable: ${expectedKeys.join(', ') || 'any'}.`,
          userPrompt: trimmed,
          schema: parsedFactsSchema,
          timeoutMs: this.timeoutMs,
        });
        if (Object.keys(result.facts).length > 0) {
          return result.facts;
        }
      } catch (err: unknown) {
        this.logger.warn(
          { event: 'sms_fact_parser_llm_fallback', err },
          'LLM SMS parsing failed, using deterministic fallback',
        );
      }
    }

    return parseDeterministicFacts(trimmed, expectedKeys);
  }
}

export function parseDeterministicFacts(
  body: string,
  expectedKeys: readonly string[],
): Record<string, string> {
  const facts: Record<string, string> = {};
  const lines = body
    .split(/[\n;]+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  for (const line of lines) {
    const match = /^([a-zA-Z0-9_ .-]+?)\s*[:=]\s*(.+)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      const normalizedKey = match[1].trim().toLowerCase().replaceAll(/\s+/g, '_');
      const value = match[2].trim();
      if (normalizedKey.length > 0 && value.length > 0) {
        facts[normalizedKey] = value;
      }
    }
  }

  if (Object.keys(facts).length === 0 && expectedKeys.length === 1) {
    const onlyKey = expectedKeys[0];
    if (onlyKey !== undefined) {
      facts[onlyKey] = body.trim();
    }
  }

  return facts;
}
