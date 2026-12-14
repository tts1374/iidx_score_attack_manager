import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

type Handler = (event: never) => void;
let listeners: Record<string, Handler>;
let network: ReturnType<typeof vi.fn<typeof fetch>>;
let match: ReturnType<typeof vi.fn>;
let open: ReturnType<typeof vi.fn>;
let put: ReturnType<typeof vi.fn>;
let addAll: ReturnType<typeof vi.fn>;
let keys: ReturnType<typeof vi.fn>;
let remove: ReturnType<typeof vi.fn>;
let claim: ReturnType<typeof vi.fn>;
let skipWaiting: ReturnType<typeof vi.fn>;
let bypass: (url: string) => boolean;

describe.each(['typed', 'public'])('%s service worker', (variant) => {
beforeEach(async () => {
  vi.resetModules();
  listeners = {};
  network = vi.fn<typeof fetch>().mockImplementation(async () => new Response('network'));
  match = vi.fn().mockResolvedValue(undefined);
  put = vi.fn().mockResolvedValue(undefined);
  addAll = vi.fn().mockResolvedValue(undefined);
  open = vi.fn().mockResolvedValue({ put, addAll });
  keys = vi.fn().mockResolvedValue(['old-shell', 'iidx-app-shell-v3']);
  remove = vi.fn().mockResolvedValue(true);
  claim = vi.fn().mockResolvedValue(undefined);
  skipWaiting = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('fetch', network);
  vi.stubGlobal('caches', { match, open, keys, delete: remove });
  vi.stubGlobal('self', {
    registration: { scope: 'https://app.test/base/' }, location: { origin: 'https://app.test' },
    clients: { claim }, skipWaiting,
    addEventListener: (name: string, callback: Handler) => { listeners[name] = callback; },
  });
  if (variant === 'typed') {
    bypass = (await import('../sw/service-worker')).shouldBypassScoreAttackApiCache;
  } else {
    const source = readFileSync(new URL('../../web-app/public/sw.js', import.meta.url), 'utf8');
    bypass = runInNewContext(`${source}\nshouldBypassScoreAttackApiCache`, {
      self: globalThis.self, fetch: network, caches: globalThis.caches, URL, Response, Headers,
    }) as typeof bypass;
  }
});

afterEach(() => { vi.unstubAllGlobals(); });

async function fetchEvent(url: string, options: { method?: string; mode?: string; cache?: string } = {}) {
  // Navigation requests cannot be constructed in Node; model the browser event boundary.
  const request = { url, method: 'GET', mode: 'cors', cache: 'default', ...options };
  let pending: Promise<Response> | undefined;
  const respondWith = vi.fn((result: Promise<Response>) => { pending = result; });
  listeners.fetch!({ request, respondWith } as never);
  return { request, respondWith, response: await pending };
}

function expectIsolation(response: Response | undefined) {
  expect(response?.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
  expect(response?.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
  expect(response?.headers.get('Cross-Origin-Resource-Policy')).toBe('cross-origin');
}

describe('Score Attack SW Network-Only boundary', () => {
  it.each([
    'https://app.test/api/sa', 'https://app.test/api/sa/',
    'https://app.test/api/sa/tournaments/id/results?fresh=1',
    'https://app.test/api/sa/tournaments/id',
    'https://app.test/api/sa/tournaments/id/admin/submissions',
    'https://app.test/api/sa/images/tournament/submission.webp',
    'https://worker.example.workers.dev/api/sa/images/t/s.webp',
    'https://worker.example.workers.dev/api/sa/tournaments/id/results',
  ])('never reads/writes Cache API for %s', async (url) => {
    expect(bypass(url)).toBe(true);
    match.mockResolvedValue(new Response('stale cached private response'));
    const { request, respondWith, response } = await fetchEvent(url);
    expect(respondWith).toHaveBeenCalledTimes(1);
    expect(network).toHaveBeenCalledWith(request, { cache: 'no-store' });
    expect(await response?.text()).toBe('network');
    expectIsolation(response);
    expect(match).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it.each([
    ['POST', 'ocr'],
    ['POST', 'tournaments/id/submissions'],
    ['PATCH', 'tournaments/id/admin/settings'],
    ['PATCH', 'tournaments/id/admin/submissions/sub'],
    ['DELETE', 'tournaments/id'],
  ])('does not intercept %s /api/sa/%s or consume its body', (method, path) => {
    const form = new FormData();
    form.set('image', new Blob(['image'], { type: 'image/webp' }), 'image.webp');
    form.set('payload', JSON.stringify({ songId: 'song' }));
    const request = new Request(`https://worker.test/api/sa/${path}`, {
      method, body: method === 'POST' ? form : JSON.stringify({ isResultPublic: true }),
    });
    const respondWith = vi.fn();
    listeners.fetch!({ request, respondWith } as never);
    expect(respondWith).not.toHaveBeenCalled();
    expect(request.bodyUsed).toBe(false);
    expect(network).not.toHaveBeenCalled();
    expect(match).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it('does not turn API navigation/network errors into an app-shell response', async () => {
    network.mockRejectedValue(new Error('offline'));
    await expect(fetchEvent('https://app.test/api/sa/tournaments/id/results', { mode: 'navigate' })).rejects.toThrow('offline');
    expect(match).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['https://app.test/api/safe', 'https://app.test/api/sa-other',
    'https://app.test/base/assets/app.js', 'https://app.test/tournaments/id/results'])('keeps the bypass path narrowly scoped for %s', (url) => {
    expect(bypass(url)).toBe(false);
  });
});

describe('existing SW behavior', () => {
  it('serves cached assets with isolation headers', async () => {
    match.mockResolvedValue(new Response('cached'));
    const { response } = await fetchEvent('https://app.test/base/assets/app.js');
    expect(await response?.text()).toBe('cached');
    expectIsolation(response);
    expect(network).not.toHaveBeenCalled();
  });

  it('fetches and caches a normal asset cache miss', async () => {
    const { request, response } = await fetchEvent('https://app.test/base/assets/app.js');
    expect(await response?.text()).toBe('network');
    expectIsolation(response);
    expect(put).toHaveBeenCalledWith(request, expect.any(Response));
    expect(await (put.mock.calls[0]![1] as Response).text()).toBe('network');
  });

  it('preserves song master and explicit no-store bypasses', async () => {
    await fetchEvent('https://github.com/tts1374/iidx_all_songs_master/releases/latest/download/latest.json');
    await fetchEvent('https://app.test/base/song-master/songs.sqlite');
    await fetchEvent('https://app.test/base/fresh.json', { cache: 'no-store' });
    expect(network.mock.calls.every((call) => call[1]?.cache === 'no-store')).toBe(true);
    expect(match).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('preserves navigation network responses and offline app-shell fallback', async () => {
    const { response } = await fetchEvent('https://app.test/base/import/confirm?p=sample', { mode: 'navigate' });
    expectIsolation(response);
    expect(open).not.toHaveBeenCalled();
    network.mockRejectedValueOnce(new Error('offline'));
    match.mockResolvedValueOnce(new Response('shell'));
    const offline = await fetchEvent('https://app.test/base/tournaments/id/admin', { mode: 'navigate' });
    expect(match).toHaveBeenCalledWith('/base/index.html');
    expect(await offline.response?.text()).toBe('shell');
    expectIsolation(offline.response);
  });

  it('preserves install, activation, version messages and skip waiting', async () => {
    let pending: Promise<unknown> | undefined;
    const event = { waitUntil: (p: Promise<unknown>) => { pending = p; } };
    listeners.install!(event as never);
    await pending;
    expect(addAll).toHaveBeenCalledWith(['/base/', '/base/index.html']);
    listeners.activate!(event as never);
    await pending;
    expect(remove).toHaveBeenCalledWith('old-shell');
    expect(remove).not.toHaveBeenCalledWith('iidx-app-shell-v3');
    expect(claim).toHaveBeenCalled();
    const postMessage = vi.fn();
    listeners.message!({ data: { type: 'GET_SW_VERSION' }, ports: [{ postMessage }] } as never);
    expect(postMessage).toHaveBeenCalledWith({ type: 'SW_VERSION', value: expect.any(String) });
    listeners.message!({ data: { type: 'SKIP_WAITING' } } as never);
    expect(skipWaiting).toHaveBeenCalledTimes(1);
  });

  it('leaves non-API writes outside the cache handler', async () => {
    const { respondWith, response } = await fetchEvent('https://app.test/upload', { method: 'POST' });
    expect(respondWith).not.toHaveBeenCalled();
    expect(response).toBeUndefined();
    expect(network).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
});
});
