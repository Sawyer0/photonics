import { describe, expect, it } from 'vitest';
import {
  isValidVoiceTargetEndpoint,
  mapBrowserLinePhrase,
  normalizeSpokenPhone,
  parseDefaultVoiceTargets,
  resolveVoiceTargets,
} from '../../src/modules/channel-router/voice-launch-targets.js';

describe('voice launch targets', () => {
  it('maps browser-line phrases to sandbox client endpoints', () => {
    expect(mapBrowserLinePhrase('use browser line 2')).toBe(
      'client:browser-line-2',
    );
    expect(mapBrowserLinePhrase('the web sandbox line 1 please')).toBe(
      'client:browser-line-1',
    );
    expect(mapBrowserLinePhrase('no line here')).toBeNull();
  });

  it('normalizes only explicit international numbers to E.164', () => {
    expect(normalizeSpokenPhone('+1 (415) 555-0101')).toEqual({
      kind: 'E164',
      e164: '+14155550101',
    });
    expect(normalizeSpokenPhone('415 555 0101')).toEqual({
      kind: 'NEEDS_COUNTRY_CODE',
      digits: '4155550101',
    });
    expect(normalizeSpokenPhone('twelve')).toEqual({ kind: 'UNREADABLE' });
  });

  it('resolves spoken targets and reports numbers needing a country code', () => {
    const resolved = resolveVoiceTargets(
      ['browser line 3', '+14155550101', '555 0102'],
      [],
    );
    expect(resolved.targets.map((target) => target.phone)).toEqual([
      'client:browser-line-3',
      '+14155550101',
    ]);
    expect(resolved.needsCountryCodeFor).toEqual(['555 0102']);
  });

  it('falls back to configured default targets when nothing was spoken', () => {
    const defaults = parseDefaultVoiceTargets(
      '+14155550101, client:browser-line-1',
    );
    expect(resolveVoiceTargets([], defaults).targets).toHaveLength(2);
    expect(isValidVoiceTargetEndpoint('+14155550101')).toBe(true);
    expect(isValidVoiceTargetEndpoint('client:browser-line-12')).toBe(true);
    expect(isValidVoiceTargetEndpoint('555-0101')).toBe(false);
  });
});
