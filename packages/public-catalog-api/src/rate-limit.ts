import { sha256Text } from '@iidx/shared';

export function getClientIp(request: Request): string {
  const cfConnectingIp = request.headers.get('CF-Connecting-IP');
  if (cfConnectingIp?.trim()) {
    return cfConnectingIp.trim();
  }

  return 'unknown';
}

export function buildRequestFingerprint(
  request: Request,
  salt: string,
): string {
  return sha256Text(`${salt}:${getClientIp(request)}`);
}

export function getRateLimitWindowStart(
  now: Date,
  windowSeconds: number,
): string {
  return new Date(now.getTime() - windowSeconds * 1000).toISOString();
}
