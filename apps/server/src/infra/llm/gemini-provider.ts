import { GoogleGenAI } from '@google/genai';
import { CallActorToolCallSchema, type CallActorToolCall } from '@swarm-voice/contracts';
import { ExternalGatewayError } from '../errors.js';
import {
  executeWithRetry,
  resolveRetryPolicyOptions,
  type RetryPolicyAdapterConfig,
  type RetryPolicyOptions,
} from '../retry-policy.js';
import type {
  LlmChatMessage,
  LlmGateway,
  LlmStreamChatRequest,
  LlmStreamChunk,
  LlmStructuredJsonRequest,
} from './llm-gateway.js';

export interface GeminiGenerateContentParams {
  readonly model: string;
  readonly contents:
    | string
    | Array<{
        readonly role: 'user' | 'model';
        readonly parts: Array<{ readonly text: string }>;
      }>;
  readonly config: {
    readonly systemInstruction?: string;
    readonly responseMimeType?: string;
    readonly maxOutputTokens?: number;
    readonly abortSignal?: AbortSignal;
    readonly tools?: Array<{
      readonly functionDeclarations: Array<{
        readonly name: string;
        readonly description: string;
        readonly parametersJsonSchema: Record<string, unknown>;
      }>;
    }>;
  };
}

export interface GeminiFunctionCall {
  readonly name?: string | undefined;
  readonly args?: Record<string, unknown> | undefined;
}

export interface GeminiSdkClient {
  models: {
    generateContent(
      params: GeminiGenerateContentParams,
    ): Promise<{ readonly text?: string | undefined }>;
    generateContentStream(
      params: GeminiGenerateContentParams,
    ): Promise<AsyncIterable<{
      readonly text?: string | undefined;
      readonly functionCalls?: ReadonlyArray<GeminiFunctionCall> | undefined;
    }>>;
  };
}

export interface GeminiProviderConfig extends RetryPolicyAdapterConfig {
  readonly apiKey: string;
  readonly defaultModel?: string;
  readonly defaultMaxOutputTokens?: number;
  readonly sdkClient?: GeminiSdkClient;
}

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

function formatGeminiMessages(messages: readonly LlmChatMessage[]): {
  readonly systemInstruction: string | undefined;
  readonly contents: Array<{
    readonly role: 'user' | 'model';
    readonly parts: Array<{ readonly text: string }>;
  }>;
} {
  const systemParts: string[] = [];
  const contents: Array<{
    readonly role: 'user' | 'model';
    readonly parts: Array<{ readonly text: string }>;
  }> = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      systemParts.push(msg.content);
      continue;
    }
    contents.push({
      role: msg.role === 'user' ? 'user' : 'model',
      parts: [{ text: msg.content }],
    });
  }

  return {
    systemInstruction: systemParts.length > 0 ? systemParts.join('\n') : undefined,
    contents,
  };
}

export class GeminiProvider implements LlmGateway {
  private readonly sdk: GeminiSdkClient;
  private readonly defaultModel: string;
  private readonly defaultMaxOutputTokens: number;
  private readonly retryPolicy: RetryPolicyOptions;

  public constructor(config: GeminiProviderConfig) {
    this.defaultModel = config.defaultModel ?? DEFAULT_GEMINI_MODEL;
    this.defaultMaxOutputTokens = config.defaultMaxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    this.retryPolicy = resolveRetryPolicyOptions(config, { timeoutMs: DEFAULT_TIMEOUT_MS });
    this.sdk = config.sdkClient ?? new GoogleGenAI({ apiKey: config.apiKey });
  }

  public async generateStructuredJson<TOutput>(
    request: LlmStructuredJsonRequest<TOutput>,
  ): Promise<TOutput> {
    const rawText = await executeWithRetry(
      'gemini.generateStructuredJson',
      async (attemptSignal) => {
        const response = await this.sdk.models.generateContent({
          model: request.model ?? this.defaultModel,
          contents: request.userPrompt,
          config: {
            systemInstruction: request.systemPrompt,
            responseMimeType: 'application/json',
            maxOutputTokens: request.maxOutputTokens ?? this.defaultMaxOutputTokens,
            abortSignal: attemptSignal,
          },
        });
        if (response.text === undefined || response.text.trim() === '') {
          throw new ExternalGatewayError('Gemini returned empty structured JSON response');
        }
        return response.text;
      },
      resolveRetryPolicyOptions(
        {
          ...this.retryPolicy,
          ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
        },
        this.retryPolicy,
      ),
    );

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch (error: unknown) {
      throw new ExternalGatewayError(
        'Gemini returned invalid JSON',
        { rawLength: rawText.length },
        error,
      );
    }

    const validated = request.schema.safeParse(parsedJson);
    if (!validated.success) {
      throw new ExternalGatewayError('Gemini JSON failed schema validation', {
        issues: validated.error.issues,
      });
    }
    return validated.data;
  }

  public async *streamChat(request: LlmStreamChatRequest): AsyncIterable<LlmStreamChunk> {
    const { systemInstruction, contents } = formatGeminiMessages(request.messages);
    const tools = request.tools && request.tools.length > 0
      ? [{
          functionDeclarations: request.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parametersJsonSchema: t.parameters,
          })),
        }]
      : undefined;
    const stream = await executeWithRetry(
      'gemini.streamChat',
      async (attemptSignal) =>
        this.sdk.models.generateContentStream({
          model: request.model ?? this.defaultModel,
          contents,
          config: {
            ...(systemInstruction !== undefined ? { systemInstruction } : {}),
            ...(tools !== undefined ? { tools } : {}),
            maxOutputTokens: request.maxOutputTokens ?? this.defaultMaxOutputTokens,
            abortSignal: attemptSignal,
          },
        }),
      resolveRetryPolicyOptions(
        {
          ...this.retryPolicy,
          ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
        },
        this.retryPolicy,
      ),
    );

    for await (const chunk of stream) {
      if (request.signal?.aborted) {
        throw new ExternalGatewayError('Gemini stream aborted');
      }
      const text = chunk.text ?? '';
      const toolCalls: CallActorToolCall[] = [];
      for (const fc of chunk.functionCalls ?? []) {
        if (fc.name === undefined) { continue; }
        const parsed = CallActorToolCallSchema.safeParse({ tool: fc.name, ...(fc.args ?? {}) });
        if (parsed.success) {
          toolCalls.push(parsed.data);
        }
      }
      if (text.length > 0 || toolCalls.length > 0) {
        yield {
          text,
          done: false,
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
        };
      }
    }
    yield { text: '', done: true };
  }
}
