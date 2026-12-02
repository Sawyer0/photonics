import { z } from 'zod';

const VoiceTokenResponseSchema = z.object({
  token: z.string().min(1),
  identity: z.string().min(1),
});

export type VoiceTokenResponse = z.infer<typeof VoiceTokenResponseSchema>;

export async function fetchSandboxVoiceToken(
  apiKey: string,
  identity: string,
  baseUrl = '',
): Promise<VoiceTokenResponse> {
  const response = await fetch(`${baseUrl}/v1/sandbox/voice-token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ identity }),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(
      `Voice token request failed (${response.status}): ${detail || response.statusText}`,
    );
  }

  const raw: unknown = await response.json();
  return VoiceTokenResponseSchema.parse(raw);
}
