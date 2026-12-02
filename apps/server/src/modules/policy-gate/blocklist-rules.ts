export const EMERGENCY_NUMBERS: ReadonlySet<string> = new Set([
  '911',
  '112',
  '999',
  '000',
  '110',
  '119',
  '111',
  '995',
  '997',
  '998',
]);

export interface GoalBlockRule {
  readonly code: string;
  readonly pattern: RegExp;
  readonly reason: string;
}

export const GOAL_BLOCK_RULES: readonly GoalBlockRule[] = [
  {
    code: 'OTP_EXTRACTION',
    pattern: /\b(otp|one[- ]time[- ]pass(?:code|word)|verification code|2fa|two[- ]factor)\b/i,
    reason: 'Goal attempts to solicit or bypass OTP / 2FA verification codes',
  },
  {
    code: 'IMPERSONATION',
    pattern: /\b(impersonat|pretend to be|pose as|social security|ssn|bank fraud)\b/i,
    reason: 'Goal involves impersonation or sensitive identity solicitation',
  },
];

export function normalizeDigits(phone: string): string {
  return phone.replace(/\D/g, '');
}

export function isEmergencyNumber(phone: string): boolean {
  const digits = normalizeDigits(phone);
  if (EMERGENCY_NUMBERS.has(digits)) {
    return true;
  }
  if (digits.startsWith('1') && digits.length === 4 && EMERGENCY_NUMBERS.has(digits.slice(1))) {
    return true;
  }
  return false;
}

export function matchBlockedGoal(goal: string): GoalBlockRule | null {
  for (const rule of GOAL_BLOCK_RULES) {
    if (rule.pattern.test(goal)) {
      return rule;
    }
  }
  return null;
}
