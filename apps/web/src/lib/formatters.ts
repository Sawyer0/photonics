export function formatDurationSeconds(seconds: number): string {
  const rounded = Math.max(0, Math.floor(seconds));
  if (rounded < 60) {
    return `${rounded}s`;
  }
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return rem === 0 ? `${mins}m` : `${mins}m ${rem}s`;
}

export function formatCurrencyUsd(amount: number): string {
  return `$${Math.round(amount)}`;
}

export function formatBlackboardVersion(version: number): string {
  return `v${version}`;
}

export function formatTimeShort(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return isoTimestamp;
  }
  return date.toISOString().slice(11, 19);
}

export function assertNever(value: never): never {
  throw new Error(`Unhandled discriminated union member: ${JSON.stringify(value)}`);
}
