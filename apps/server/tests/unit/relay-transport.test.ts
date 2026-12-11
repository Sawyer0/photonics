import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/infra/logger.js';
import { ConversationRelayTransport } from '../../src/modules/call-actor/relay-transport.js';
import type {
  CloseReason,
  SessionSetup,
  SpeakerEvent,
} from '../../src/modules/call-actor/voice-session.js';

function makeTransport(sent: Array<Record<string, unknown>>): ConversationRelayTransport {
  return new ConversationRelayTransport({
    sendFrame: (raw) => {
      sent.push(JSON.parse(raw) as Record<string, unknown>);
    },
    logger: createLogger('silent'),
    correlation: () => ({ campaign_id: 'camp-1', target_call_id: 'camp-1:t1' }),
  });
}

describe('ConversationRelayTransport', () => {
  it('serializes outbound port operations into the existing relay frame shapes', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const transport = makeTransport(sent);

    await transport.speak({
      token: 'Hello',
      last: true,
      interruptible: true,
      preemptible: false,
    });
    await transport.sendHints(['Acme Auto', 'synthetic oil']);
    await transport.sendDigits('123');
    await transport.configureSession({ speechTimeout: '5000', turnMinSilence: '1500' });
    await transport.end();

    expect(sent).toEqual([
      {
        type: 'text',
        token: 'Hello',
        last: true,
        interruptible: true,
        preemptible: false,
      },
      { type: 'hints', hints: 'Acme Auto,synthetic oil' },
      { type: 'sendDigits', digits: '123' },
      { type: 'config', session: { speechTimeout: '5000', turnMinSilence: '1500' } },
      { type: 'end' },
    ]);
  });

  it('rejects outbound chunks that fail the port schema', async () => {
    const transport = makeTransport([]);
    await expect(
      transport.speak({
        token: 'Bad',
        last: true,
        // @ts-expect-error testing runtime rejection of string interruptible
        interruptible: 'any',
        preemptible: true,
      }),
    ).rejects.toThrow();
  });

  it('dispatches inbound frames to port listeners', async () => {
    const transport = makeTransport([]);
    const setups: SessionSetup[] = [];
    const utterances: string[] = [];
    const interrupts: string[] = [];
    const digits: string[] = [];
    const speakerEvents: SpeakerEvent[] = [];
    let tokensPlayed = 0;
    transport.onSetup((setup) => { setups.push(setup); });
    transport.onUtterance((text) => { utterances.push(text); });
    transport.onInterrupt((heard) => { interrupts.push(heard); });
    transport.onDtmf((digit) => { digits.push(digit); });
    transport.onSpeakerEvent((event) => { speakerEvents.push(event); });
    transport.onTokensPlayed(() => { tokensPlayed += 1; });

    await transport.receive({
      type: 'setup',
      sessionId: 'sess-1',
      callSid: 'CA1',
      connectionType: 'reconnect',
    });
    await transport.receive({ type: 'prompt', voicePrompt: 'Sure, what time?' });
    await transport.receive({ type: 'interrupt', utteranceUntilInterrupt: 'We can' });
    await transport.receive({ type: 'dtmf', digit: '7' });
    await transport.receive({
      type: 'speaker-events',
      event: 'agentSpeechEnd',
      speaker: 'agent',
      status: 'ended',
    });
    await transport.receive({ type: 'info', name: 'tokens-played' });
    await transport.receive({ type: 'info', name: 'other-info' });
    await transport.receive({ type: 'error', description: 'boom', code: 64101 });

    expect(transport.getRelaySessionId()).toBe('sess-1');
    expect(setups).toEqual([{ sessionId: 'sess-1', connectionType: 'reconnect' }]);
    expect(utterances).toEqual(['Sure, what time?']);
    expect(interrupts).toEqual(['We can']);
    expect(digits).toEqual(['7']);
    expect(speakerEvents).toEqual([
      { event: 'agentSpeechEnd', speaker: 'agent', status: 'ended' },
    ]);
    expect(tokensPlayed).toBe(1);
  });

  it('replays setup and close to listeners that subscribe late', async () => {
    const transport = makeTransport([]);
    await transport.receive({ type: 'setup', sessionId: 'sess-1', callSid: 'CA1' });
    transport.notifyClosed({ reason: 'socket_closed' });

    const setups: SessionSetup[] = [];
    const closes: CloseReason[] = [];
    transport.onSetup((setup) => { setups.push(setup); });
    transport.onClose((reason) => { closes.push(reason); });

    expect(setups).toEqual([{ sessionId: 'sess-1' }]);
    expect(closes).toEqual([{ reason: 'socket_closed' }]);
  });

  it('throws on malformed inbound frames so the socket layer can count them', async () => {
    const transport = makeTransport([]);
    await expect(transport.receive({ type: 'prompt' })).rejects.toThrow();
    await expect(transport.receive({ type: 'unknown' })).rejects.toThrow();
  });
});
