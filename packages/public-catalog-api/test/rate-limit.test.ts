import { sha256Text } from '@iidx/shared';
import { describe, expect, it, vi } from 'vitest';
import { buildRequestFingerprint, getClientIp } from '../src/rate-limit.js';

const salt = 'test-salt';
const forwardedValues = [
  undefined,
  '198.51.100.1',
  '198.51.100.2',
  '198.51.100.3, 198.51.100.4',
];

function createRequest(cfConnectingIp?: string, xForwardedFor?: string): Request {
  const headers = new Headers();
  if (cfConnectingIp !== undefined) {
    headers.set('CF-Connecting-IP', cfConnectingIp);
  }
  if (xForwardedFor !== undefined) {
    headers.set('X-Forwarded-For', xForwardedFor);
  }
  return new Request('https://api.example.com', { headers });
}

describe('client IP rate-limit fingerprints', () => {
  it.each(['203.0.113.10', '  203.0.113.10  ', '2001:db8::1'])(
    'uses CF-Connecting-IP %j and produces a stable fingerprint',
    (ip) => {
      const request = createRequest(ip);
      const expectedFingerprint = sha256Text(`${salt}:${ip.trim()}`);

      expect(getClientIp(request)).toBe(ip.trim());
      expect(buildRequestFingerprint(request, salt)).toBe(expectedFingerprint);
      expect(buildRequestFingerprint(createRequest(ip.trim()), salt)).toBe(
        expectedFingerprint,
      );
    },
  );

  it('trims the header value even if the runtime has not normalized it', () => {
    const request = createRequest();
    // Native Headers trims on construction; return the raw value to test this boundary.
    vi.spyOn(request.headers, 'get').mockReturnValue('  203.0.113.10  ');

    expect(getClientIp(request)).toBe('203.0.113.10');
    expect(buildRequestFingerprint(request, salt)).toBe(
      sha256Text(`${salt}:203.0.113.10`),
    );
  });

  describe.each([undefined, '', '   '])('CF-Connecting-IP %j', (cfIp) => {
    it.each(forwardedValues)(
      'shares the unknown fingerprint with X-Forwarded-For %j',
      (forwarded) => {
        const request = createRequest(cfIp, forwarded);

        expect(getClientIp(request)).toBe('unknown');
        expect(buildRequestFingerprint(request, salt)).toBe(
          sha256Text(`${salt}:unknown`),
        );
        expect(buildRequestFingerprint(request, salt)).toBe(
          buildRequestFingerprint(createRequest(), salt),
        );
      },
    );
  });

  it.each(forwardedValues.slice(1))(
    'keeps CF-Connecting-IP authoritative with X-Forwarded-For %j',
    (forwarded) => {
      const request = createRequest('  203.0.113.10  ', forwarded);

      expect(getClientIp(request)).toBe('203.0.113.10');
      expect(buildRequestFingerprint(request, salt)).toBe(
        buildRequestFingerprint(createRequest('203.0.113.10'), salt),
      );
    },
  );
});
