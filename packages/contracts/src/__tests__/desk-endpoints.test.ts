import { describe, expect, it } from 'vitest';
import {
  BrowserLineEndpointSchema,
  CreateDispatcherRequestSchema,
  DriverEndpointSchema,
  RelayToCallsRequestSchema,
  StartCheckinRoundRequestSchema,
} from '../index.js';

describe('desk endpoint and request schemas', () => {
  it('validates BrowserLineEndpointSchema', () => {
    expect(BrowserLineEndpointSchema.safeParse('client:browser-line-1').success).toBe(true);
    expect(BrowserLineEndpointSchema.safeParse('client:browser-line-99').success).toBe(true);
    expect(BrowserLineEndpointSchema.safeParse('client:browser-line-100').success).toBe(false);
    expect(BrowserLineEndpointSchema.safeParse('client:other-1').success).toBe(false);
    expect(BrowserLineEndpointSchema.safeParse('+13125550148').success).toBe(false);
  });

  it('validates DriverEndpointSchema for E.164 and browser lines', () => {
    expect(DriverEndpointSchema.safeParse('+13125550148').success).toBe(true);
    expect(DriverEndpointSchema.safeParse('client:browser-line-2').success).toBe(true);
    expect(DriverEndpointSchema.safeParse('312-555-0148').success).toBe(false);
    expect(DriverEndpointSchema.safeParse('').success).toBe(false);
  });

  it('validates StartCheckinRoundRequestSchema with optional driver_ids', () => {
    expect(StartCheckinRoundRequestSchema.parse({})).toEqual({
      milestone: 'in_transit',
    });
    expect(
      StartCheckinRoundRequestSchema.parse({ driver_ids: ['drv_1', 'drv_2'] }),
    ).toEqual({
      milestone: 'in_transit',
      driver_ids: ['drv_1', 'drv_2'],
    });
    expect(StartCheckinRoundRequestSchema.safeParse({ driver_ids: [] }).success).toBe(false);
    expect(StartCheckinRoundRequestSchema.safeParse({ driver_ids: [''] }).success).toBe(false);
  });

  it('validates CreateDispatcherRequestSchema', () => {
    expect(CreateDispatcherRequestSchema.parse({ display_name: '  Avery Chen  ' })).toEqual({
      display_name: 'Avery Chen',
    });
    expect(CreateDispatcherRequestSchema.safeParse({ display_name: '   ' }).success).toBe(false);
    expect(
      CreateDispatcherRequestSchema.safeParse({ display_name: 'A'.repeat(81) }).success,
    ).toBe(false);
  });

  it('validates RelayToCallsRequestSchema', () => {
    expect(
      RelayToCallsRequestSchema.parse({
        target_call_ids: ['call_1'],
        message: '  Pull into dock 3  ',
      }),
    ).toEqual({
      target_call_ids: ['call_1'],
      message: 'Pull into dock 3',
    });
    expect(
      RelayToCallsRequestSchema.safeParse({
        target_call_ids: [],
        message: 'Hello',
      }).success,
    ).toBe(false);
    expect(
      RelayToCallsRequestSchema.safeParse({
        target_call_ids: ['call_1'],
        message: '   ',
      }).success,
    ).toBe(false);
    expect(
      RelayToCallsRequestSchema.safeParse({
        target_call_ids: ['call_1'],
        message: 'x'.repeat(501),
      }).success,
    ).toBe(false);
  });
});
