import { describe, expect, it, vi } from 'vitest';
import type { PublicCatalogEnv } from '../src/env.js';
import { createWorkerHandler } from '../src/index.js';

const origin = 'https://example.com';
const clientIp = '192.0.2.10';
const routes = [
  { path: '/api/sa/ocr', binding: 'SA_OCR_RATE_LIMIT', code: 'OCR_RATE_LIMITED' },
  { path: '/api/sa/tournaments/example/submissions', binding: 'SA_SUBMISSIONS_RATE_LIMIT', code: 'RATE_LIMITED' },
  { path: '/api/sa/tournaments', binding: 'SA_TOURNAMENT_CREATE_RATE_LIMIT', code: 'RATE_LIMITED' },
] as const;

function setup() {
  const prepare = vi.fn();
  const batch = vi.fn();
  const put = vi.fn();
  const fetchImpl = vi.fn<typeof fetch>();
  const limits = {
    SA_OCR_RATE_LIMIT: { limit: vi.fn<RateLimit['limit']>().mockResolvedValue({ success: false }) },
    SA_SUBMISSIONS_RATE_LIMIT: { limit: vi.fn<RateLimit['limit']>().mockResolvedValue({ success: false }) },
    SA_TOURNAMENT_CREATE_RATE_LIMIT: { limit: vi.fn<RateLimit['limit']>().mockResolvedValue({ success: false }) },
  };
  const env: PublicCatalogEnv = {
    DB: { prepare, batch } as unknown as D1Database,
    EVIDENCE_BUCKET: { put } as unknown as R2Bucket,
    ALLOWED_ORIGINS: origin, RATE_LIMIT_SALT: 'test-salt',
    ...limits,
  };
  const worker = createWorkerHandler({ fetchImpl });
  const makeRequest = (path: string, method = 'POST', extras: HeadersInit = {}) => {
    const headers = new Headers({ Origin: origin, 'CF-Connecting-IP': clientIp });
    new Headers(extras).forEach((value, key) => headers.set(key, value));
    return new Request(`https://api.example.com${path}`, {
      method, headers, ...(method === 'POST' ? { body: '{}' } : {}),
    });
  };
  const call = (request: Request) => worker.fetch!(
    request as Request<unknown, IncomingRequestCfProperties>, env, {} as ExecutionContext,
  );
  return { env, limits, prepare, batch, put, fetchImpl, makeRequest, call };
}

describe('score attack write rate limits', () => {
  it.each(routes)('returns 429 before body and downstream access for $path', async ({ path, binding, code }) => {
    const s = setup();
    const request = s.makeRequest(path);
    const read = vi.spyOn(request.body!, 'getReader');

    const response = await s.call(request);

    expect(response.status).toBe(429);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(response.headers.get('Access-Control-Allow-Methods')).toBe('POST, OPTIONS');
    expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    const error = { code, message: expect.any(String) };
    if (code === 'OCR_RATE_LIMITED') {
      expect(response.headers.get('Vary')).toBe('Origin');
      expect(response.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type, X-Browser-Id');
      expect(await response.json()).toEqual({ ocrStatus: 'rate_limited', verified: false, fallbackToManual: true, error });
    } else {
      expect(response.headers.get('Vary')).toBe('Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
      expect(response.headers.get('Access-Control-Allow-Headers')).toBe('content-type, x-browser-id, x-admin-token');
      expect(response.headers.get('Access-Control-Max-Age')).toBe('86400');
      expect(await response.json()).toEqual({ error });
    }
    expect(s.limits[binding].limit).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    expect(request.bodyUsed).toBe(false);
    for (const downstream of [s.prepare, s.batch, s.put, s.fetchImpl]) {
      expect(downstream).not.toHaveBeenCalled();
    }
  });

  it.each(routes)('fails closed when $binding is missing', async ({ path, binding }) => {
    const s = setup();
    delete s.env[binding];
    const request = s.makeRequest(path);

    const response = await s.call(request);

    expect(response.status).toBe(500);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(await response.json()).toEqual({ error: { code: 'INTERNAL_ERROR', message: expect.any(String) } });
    expect(request.bodyUsed).toBe(false);
    for (const upstream of [...Object.values(s.limits).map(({ limit }) => limit), s.prepare, s.batch, s.put, s.fetchImpl]) {
      expect(upstream).not.toHaveBeenCalled();
    }
  });

  it('uses the same key when only X-Forwarded-For changes', async () => {
    const s = setup();
    const { path } = routes[0];
    await s.call(s.makeRequest(path, 'POST', { 'X-Forwarded-For': '198.51.100.1' }));
    await s.call(s.makeRequest(path, 'POST', { 'X-Forwarded-For': '198.51.100.2' }));
    await s.call(s.makeRequest(path, 'POST', { 'CF-Connecting-IP': '192.0.2.11' }));

    const calls = s.limits.SA_OCR_RATE_LIMIT.limit.mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual(calls[1]);
    expect(calls[0]).not.toEqual(calls[2]);
  });

  it('validates origin, route and method and answers preflights before checking limits', async () => {
    const s = setup();
    for (const { path } of routes) {
      const preflight = await s.call(s.makeRequest(path, 'OPTIONS', { 'Access-Control-Request-Method': 'POST' }));
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('Cache-Control')).toBe('no-store');
      expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(origin);
      expect((await s.call(s.makeRequest(path, 'POST', { Origin: 'https://other.example' }))).status).toBe(403);
      expect((await s.call(s.makeRequest(path, 'GET'))).status).toBe(405);
    }
    expect((await s.call(s.makeRequest('/api/sa/unknown'))).status).toBe(404);
    for (const { limit } of Object.values(s.limits)) {
      expect(limit).not.toHaveBeenCalled();
    }
  });
});
