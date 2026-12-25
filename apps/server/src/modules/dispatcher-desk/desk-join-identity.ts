export const DISPATCHER_IDENTITY_PREFIX = 'dispatcher_';

export function buildDispatcherIdentity(dispatcherId: string): string {
  return `${DISPATCHER_IDENTITY_PREFIX}${dispatcherId}`;
}

export function parseDispatcherIdentity(from: string): string | null {
  const raw = from.startsWith('client:') ? from.slice('client:'.length) : from;
  if (!raw.startsWith(DISPATCHER_IDENTITY_PREFIX)) {
    return null;
  }
  const id = raw.slice(DISPATCHER_IDENTITY_PREFIX.length);
  return id.length > 0 ? id : null;
}
