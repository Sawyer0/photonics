import { GoogleGenAI } from '@google/genai';
import { ExternalGatewayError } from '../errors.js';
import { executeWithRetry, type SleepFn } from '../retry-policy.js';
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
  };
}

export interface GeminiSdkClient {
  models: {
    generateContent(
      params: GeminiGenerateContentParams,
    ): Promise<{ readonly text?: string | undefined }>;
    generateContentStream(
      params: GeminiGenerateContentParams,
    ): Promise<AsyncIterable<{ readonly text?: string | undefined }>>;
  };
}

export interface GeminiProviderConfig {
  readonly apiKey: string;
  readonly defaultModel?: string;
  readonly defaultMaxOutputTokens?: number;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly sdkClient?: GeminiSdkClient;
  readonly sleep?: SleepFn;
  readonly random?: () => number;
}

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 200;
const DEFAULT_MAX_DELAY_MS = 2_000;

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
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly sleep: SleepFn | undefined;
  private readonly random: (() => number) | undefined;

  public constructor(config: GeminiProviderConfig) {
    this.defaultModel = config.defaultModel ?? DEFAULT_GEMINI_MODEL;
    this.defaultMaxOutputTokens = config.defaultMaxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxAttempts = config.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.baseDelayMs = config.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
    this.maxDelayMs = config.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
    this.sleep = config.sleep;
    this.random = config.random;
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
      {
        maxAttempts: this.maxAttempts,
        baseDelayMs: this.baseDelayMs,
        maxDelayMs: this.maxDelayMs,
        timeoutMs: request.timeoutMs ?? this.timeoutMs,
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
        ...(this.sleep !== undefined ? { sleep: this.sleep } : {}),
        ...(this.random !== undefined ? { random: this.random } : {}),
      },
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
    const stream = await executeWithRetry(
      'gemini.streamChat',
      async (attemptSignal) =>
        this.sdk.models.generateContentStream({
          model: request.model ?? this.defaultModel,
          contents,
          config: {
            ...(systemInstruction !== undefined ? { systemInstruction } : {}),
            maxOutputTokens: request.maxOutputTokens ?? this.defaultMaxOutputTokens,
            abortSignal: attemptSignal,
          },
        }),
      {
        maxAttempts: this.maxAttempts,
        baseDelayMs: this.baseDelayMs,
        maxDelayMs: this.maxDelayMs,
        timeoutMs: request.timeoutMs ?? this.timeoutMs,
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
        ...(this.sleep !== undefined ? { sleep: this.sleep } : {}),
        ...(this.random !== undefined ? { random: this.random } : {}),
      },
    );

    for await (const chunk of stream) {
      if (request.signal?.aborted) {
        throw new ExternalGatewayError('Gemini stream aborted');
      }
      const text = chunk.text ?? '';
      if (text.length > 0) {
        yield { text, done: false };
      }
    }
    yield { text: '', done: true };
  }
}
