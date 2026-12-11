import { describe, expect, it, vi } from 'vitest';

const captured: Array<Record<string, unknown>> = [];

vi.mock('openai', () => ({
  default: class {
    public constructor(options: Record<string, unknown>) {
      captured.push(options);
    }
  },
}));

import { OpenAIProvider } from '../../src/infra/llm/openai-provider.js';

describe('OpenAIProvider endpoint configuration', () => {
  it('passes baseURL only when configured and keeps maxRetries', () => {
    void new OpenAIProvider({
      apiKey: 'test-key',
      baseUrl: 'https://api.groq.com/openai/v1',
    });
    void new OpenAIProvider({ apiKey: 'test-key' });

    expect(captured[0]).toMatchObject({
      apiKey: 'test-key',
      maxRetries: 0,
      baseURL: 'https://api.groq.com/openai/v1',
    });
    const withoutBaseUrl = captured[1] ?? {};
    expect(withoutBaseUrl).toMatchObject({ apiKey: 'test-key', maxRetries: 0 });
    expect(Object.hasOwn(withoutBaseUrl, 'baseURL')).toBe(false);
  });
});
