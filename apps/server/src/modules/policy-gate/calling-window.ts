import type { Clock } from '../../infra/clock.js';
import { PolicyViolationError } from '../../infra/errors.js';
import { normalizeDigits } from './blocklist-rules.js';

export const DEFAULT_CALLING_WINDOW_START_HOUR = 8;
export const DEFAULT_CALLING_WINDOW_END_HOUR = 21;
export const DEFAULT_TIMEZONE = 'America/New_York';

const AREA_CODE_TIMEZONES: Readonly<Record<string, string>> = {
  '201': 'America/New_York',
  '202': 'America/New_York',
  '212': 'America/New_York',
  '213': 'America/Los_Angeles',
  '303': 'America/Denver',
  '305': 'America/New_York',
  '312': 'America/Chicago',
  '404': 'America/New_York',
  '415': 'America/Los_Angeles',
  '512': 'America/Chicago',
  '602': 'America/Phoenix',
  '617': 'America/New_York',
  '650': 'America/Los_Angeles',
  '702': 'America/Los_Angeles',
  '713': 'America/Chicago',
  '801': 'America/Denver',
  '917': 'America/New_York',
};

export interface CallingWindowOptions {
  readonly startHour?: number;
  readonly endHour?: number;
}

export function resolveTargetTimezone(phone: string, explicitTimezone?: string): string {
  if (explicitTimezone !== undefined && explicitTimezone.trim().length > 0) {
    return explicitTimezone;
  }
  const digits = normalizeDigits(phone);
  const national = digits.startsWith('1') && digits.length === 11 ? digits.slice(1) : digits;
  if (national.length === 10) {
    const areaCode = national.slice(0, 3);
    const mapped = AREA_CODE_TIMEZONES[areaCode];
    if (mapped !== undefined) {
      return mapped;
    }
  }
  return DEFAULT_TIMEZONE;
}

export function getLocalHour(clock: Clock, timeZone: string): number {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      hour12: false,
    });
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new PolicyViolationError(`Invalid timezone: ${timeZone}`, {
      timezone: timeZone,
      reason,
    });
  }
  const formatted = formatter.format(clock.now());
  const parsed = Number.parseInt(formatted, 10);
  if (Number.isNaN(parsed)) {
    return 0;
  }
  return parsed === 24 ? 0 : parsed;
}

export function isWithinCallingWindow(
  clock: Clock,
  phone: string,
  explicitTimezone?: string,
  options: CallingWindowOptions = {},
): boolean {
  const startHour = options.startHour ?? DEFAULT_CALLING_WINDOW_START_HOUR;
  const endHour = options.endHour ?? DEFAULT_CALLING_WINDOW_END_HOUR;
  const timeZone = resolveTargetTimezone(phone, explicitTimezone);
  const localHour = getLocalHour(clock, timeZone);
  return localHour >= startHour && localHour < endHour;
}
