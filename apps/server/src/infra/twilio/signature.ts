import { createHmac, timingSafeEqual } from 'node:crypto';

export interface TwilioSignatureVerifyInput {
  readonly publicBaseUrl: string;
  readonly requestUrl: string;
  readonly params: Readonly<Record<string, string>>;
  readonly signature: string | undefined;
}

export interface TwilioSignatureVerifier {
  verify(input: TwilioSignatureVerifyInput): boolean;
}

export function buildTwilioPublicUrl(publicBaseUrl: string, requestUrl: string): string {
  const normalizedBase = publicBaseUrl.endsWith('/')
    ? publicBaseUrl.slice(0, -1)
    : publicBaseUrl;
  const normalizedPath = requestUrl.startsWith('/') ? requestUrl : `/${requestUrl}`;
  return `${normalizedBase}${normalizedPath}`;
}

export function computeTwilioSignature(
  authToken: string,
  url: string,
  params: Readonly<Record<string, string>>,
): string {
  const sortedKeys = Object.keys(params).sort();
  let payload = url;
  for (const key of sortedKeys) {
    const value = params[key];
    if (value !== undefined) {
      payload += `${key}${value}`;
    }
  }
  return createHmac('sha1', authToken).update(payload, 'utf8').digest('base64');
}

export function createTwilioSignatureVerifier(authToken: string): TwilioSignatureVerifier {
  return {
    verify(input: TwilioSignatureVerifyInput): boolean {
      if (input.signature === undefined || input.signature.length === 0) {
        return false;
      }
      const fullUrl = buildTwilioPublicUrl(input.publicBaseUrl, input.requestUrl);
      const expected = computeTwilioSignature(authToken, fullUrl, input.params);
      const expectedBuf = Buffer.from(expected, 'utf8');
      const actualBuf = Buffer.from(input.signature, 'utf8');
      if (expectedBuf.length !== actualBuf.length) {
        return false;
      }
      return timingSafeEqual(expectedBuf, actualBuf);
    },
  };
}
