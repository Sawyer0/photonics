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

const LOAD_STATUS_CLASSES: Readonly<Record<'GREEN' | 'YELLOW' | 'RED', string>> = {
  GREEN: 'bg-status-active/20 text-status-active',
  YELLOW: 'bg-status-hold/20 text-status-hold',
  RED: 'bg-status-danger/20 text-status-danger',
};

/** Static Tailwind classes per load status (never a dynamic class name). */
export function loadStatusBadgeClass(status: 'GREEN' | 'YELLOW' | 'RED'): string {
  return LOAD_STATUS_CLASSES[status];
}

export function formatEta(isoTimestamp: unknown): string | null {
  if (typeof isoTimestamp !== 'string' || isoTimestamp.trim().length === 0) {
    return null;
  }
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return isoTimestamp;
  }
  return date.toISOString().slice(0, 16).replace('T', ' ');
}

/** Coarse, honest duration: seconds under a minute, otherwise minutes+seconds. */
export function formatDurationSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return minutes === 0 ? `${seconds}s` : `${minutes}m ${seconds}s`;
}

/** Two-letter uppercase initials for compact avatar toggles. */
export function formatInitials(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter((p) => p.length > 0);
  if (parts.length === 0) return '?';
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : (parts[0]?.[1] ?? '');
  return `${first}${last}`.toUpperCase();
}
