import { describe, expect, it, vi } from 'vitest';

const captured: {
  gemini: Array<Record<string, unknown>>;
  openai: Array<Record<string, unknown>>;
} = { gemini: [], openai: [] };

vi.mock('../../src/infra/llm/gemini-provider.js', () => ({
  GeminiProvider: class {
    public constructor(options: Record<string, unknown>) {
      captured.gemini.push(options);
    }
    public async generateStructuredJson(): Promise<never> {
      throw new Error('unused');
    }
    public async *streamChat(): AsyncIterable<never> {
      throw new Error('unused');
    }
  },
}));

vi.mock('../../src/infra/llm/openai-provider.js', () => ({
  OpenAIProvider: class {
    public constructor(options: Record<string, unknown>) {
      captured.openai.push(options);
    }
    public async generateStructuredJson(): Promise<never> {
      throw new Error('unused');
    }
    public async *streamChat(): AsyncIterable<never> {
      throw new Error('unused');
    }
  },
}));

import { createLlmGateway } from '../../src/bootstrap/server-runtime.js';
import { loadConfig } from '../../src/config.js';

describe('createLlmGateway provider selection', () => {
  it('forwards LLM_MODEL and OPENAI_BASE_URL to the OpenAI-compatible provider', () => {
    const config = loadConfig({
      SWARM_API_KEY: 'test-key',
      LLM_PROVIDER: 'openai',
      OPENAI_API_KEY: 'openai-key',
      OPENAI_BASE_URL: 'https://api.groq.com/openai/v1',
      LLM_MODEL: 'llama-3.3-70b-versatile',
    });

    createLlmGateway(config);

    expect(captured.openai.at(-1)).toEqual({
      apiKey: 'openai-key',
      baseUrl: 'https://api.groq.com/openai/v1',
      defaultModel: 'llama-3.3-70b-versatile',
    });
  });

  it('forwards LLM_MODEL to Gemini without an OpenAI base URL', () => {
    const config = loadConfig({
      SWARM_API_KEY: 'test-key',
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'gemini-key',
      LLM_MODEL: 'gemini-2.5-pro',
    });

    createLlmGateway(config);

    expect(captured.gemini.at(-1)).toEqual({
      apiKey: 'gemini-key',
      defaultModel: 'gemini-2.5-pro',
    });
  });

  it('keeps provider defaults when LLM_MODEL is unset', () => {
    const config = loadConfig({
      SWARM_API_KEY: 'test-key',
      LLM_PROVIDER: 'openai',
      OPENAI_API_KEY: 'openai-key',
    });

    createLlmGateway(config);

    const options = captured.openai.at(-1) ?? {};
    expect(Object.hasOwn(options, 'defaultModel')).toBe(false);
    expect(Object.hasOwn(options, 'baseUrl')).toBe(false);
  });
});
