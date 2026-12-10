import type { CallActorToolCall, InboundTriageToolCall } from '@swarm-voice/contracts';
import type { z } from 'zod';

export interface LlmChatMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
}

export interface LlmToolDeclaration {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

export interface LlmStructuredJsonRequest<TOutput> {
  readonly model?: string;
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly schema: z.ZodType<TOutput>;
  readonly maxOutputTokens?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface LlmStreamChatRequest {
  readonly model?: string;
  readonly messages: readonly LlmChatMessage[];
  readonly tools?: readonly LlmToolDeclaration[];
  readonly maxOutputTokens?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface LlmStreamChunk {
  readonly text: string;
  readonly done: boolean;
  readonly toolCalls?: readonly (CallActorToolCall | InboundTriageToolCall)[];
}

export interface LlmGateway {
  generateStructuredJson<TOutput>(
    request: LlmStructuredJsonRequest<TOutput>,
  ): Promise<TOutput>;
  streamChat(request: LlmStreamChatRequest): AsyncIterable<LlmStreamChunk>;
}
