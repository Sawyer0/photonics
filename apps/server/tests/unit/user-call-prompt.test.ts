import { describe, expect, it } from 'vitest';
import { buildUserCallPrompt } from '../../src/modules/hitl-escalator/user-call-prompt.js';

describe('user-call-prompt', () => {
  it('builds a concise 10-second ConversationRelay prompt', () => {
    const prompt = buildUserCallPrompt({
      questions: ['What is the VIN?', 'Is a $500 deposit approved?'],
      campaignGoal: 'Book oil change',
    });
    expect(prompt).toContain('10 seconds');
    expect(prompt).toContain('1. What is the VIN?');
    expect(prompt).toContain('2. Is a $500 deposit approved?');
  });
});
