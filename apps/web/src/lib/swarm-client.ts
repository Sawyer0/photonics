import { SwarmClient } from '@swarm-voice/sdk';

const SESSION_STORAGE_KEY = 'swarm_voice_api_key';

/** True when the dev proxy attaches the server's key for us. */
export function isDemoAuthEnabled(): boolean {
  return import.meta.env.VITE_DEMO_AUTH === 'true';
}

/** True when a key is already configured, so the form can stay hidden. */
export function hasConfiguredApiKey(): boolean {
  const envKey = import.meta.env.VITE_SWARM_API_KEY;
  return (
    isDemoAuthEnabled() ||
    (typeof envKey === 'string' && envKey.trim().length > 0)
  );
}

export function getStoredApiKey(): string {
  const envKey = import.meta.env.VITE_SWARM_API_KEY;
  if (typeof envKey === 'string' && envKey.trim().length > 0) {
    return envKey.trim();
  }
  if (typeof window !== 'undefined' && window.sessionStorage) {
    return window.sessionStorage.getItem(SESSION_STORAGE_KEY) ?? '';
  }
  return '';
}

export function saveStoredApiKey(apiKey: string): void {
  if (typeof window !== 'undefined' && window.sessionStorage) {
    const trimmed = apiKey.trim();
    if (trimmed.length === 0) {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, trimmed);
    }
  }
}

export function createSwarmClient(apiKey: string, baseUrl = ''): SwarmClient {
  return new SwarmClient({
    baseUrl,
    apiKey,
  });
}
