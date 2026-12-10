import { describe, expect, it } from 'vitest';
import { detectFreightException } from '../../src/modules/call-actor/freight-exception-detector.js';

function driverSays(content: string) {
  return [{ role: 'user', content }];
}

describe('detectFreightException', () => {
  it('matches every exception category', () => {
    expect(detectFreightException(driverSays('I have a blown tire'))?.category)
      .toBe('breakdown');
    expect(detectFreightException(driverSays('The rate changed at the dock'))?.category)
      .toBe('rate_change');
    expect(detectFreightException(driverSays('I am sitting in detention'))?.category)
      .toBe('detention');
    expect(detectFreightException(driverSays('Need to reroute, road closed'))?.category)
      .toBe('route_change');
    expect(detectFreightException(driverSays('I have to reject the load'))?.category)
      .toBe('rejected_load');
  });

  it('ignores negated exceptions', () => {
    expect(detectFreightException(driverSays('No breakdown, truck is fine'))).toBeNull();
    expect(
      detectFreightException(driverSays("I don't have a flat tire")),
    ).toBeNull();
    expect(
      detectFreightException(driverSays('There is not any detention')),
    ).toBeNull();
  });

  it('still matches a real exception after a bare "no" answer', () => {
    expect(
      detectFreightException(driverSays('No, I broke down on the shoulder'))?.category,
    ).toBe('breakdown');
  });

  it('matches a non-negated exception in the same sentence as a negated one', () => {
    expect(
      detectFreightException(
        driverSays('No breakdown, but I am stuck in detention'),
      )?.category,
    ).toBe('detention');
  });

  it('scans only the recent driver window and ignores agent turns', () => {
    const turns = [
      { role: 'assistant', content: 'Any breakdown?' },
      { role: 'user', content: 'All good' },
    ];
    expect(detectFreightException(turns)).toBeNull();
  });
});
