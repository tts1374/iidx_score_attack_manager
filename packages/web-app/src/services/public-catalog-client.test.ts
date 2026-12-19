import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  FetchPublicCatalogClient,
  PublicCatalogClientError,
  resolvePublicCatalogErrorI18n,
} from './public-catalog-client';

afterEach(() => vi.restoreAllMocks());

describe('resolvePublicCatalogErrorI18n', () => {
  it.each([
    new Error('Failed to fetch'),
    new PublicCatalogClientError('api', 'public catalog request failed with status 500.', undefined, 500),
    new PublicCatalogClientError('invalid_response', 'invalid JSON'),
    new PublicCatalogClientError('network', 'Failed to fetch'),
    null,
  ])('keeps technical details out of the fallback for %s', error => {
    expect(resolvePublicCatalogErrorI18n(error)).toEqual({ key: 'public_catalog.error.publish_failed' });
    expect(resolvePublicCatalogErrorI18n(error, 'public_catalog.error.list_failed')).toEqual({ key: 'public_catalog.error.list_failed' });
  });

  it.each([
    [new PublicCatalogClientError('api', 'busy', 'RATE_LIMITED', 429), 'public_catalog.error.rate_limited'],
    [new PublicCatalogClientError('api', 'busy', undefined, 429), 'public_catalog.error.rate_limited'],
    [new PublicCatalogClientError('api', 'gone', 'NOT_FOUND', 404), 'public_catalog.error.not_found'],
    [new PublicCatalogClientError('unavailable', 'not configured'), 'public_catalog.error.unavailable'],
  ])('preserves known errors for %s', (error, key) => {
    expect(resolvePublicCatalogErrorI18n(error)).toEqual({ key });
  });

  it('offers a connection remedy for an unknown error while offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(resolvePublicCatalogErrorI18n(new Error('Failed to fetch'))).toEqual({ key: 'error.network.offline' });
  });
});
describe('FetchPublicCatalogClient', () => {
  it('registers tournaments for the local publish flow', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(
        'https://catalog.example.test/api/public-tournaments',
      );

      return new Response(
        JSON.stringify({
          status: 'created',
          publicId: 'public-created-id',
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
          },
        },
      );
    });
    const client = new FetchPublicCatalogClient(
      {
        apiBaseUrl: 'https://catalog.example.test/',
        source: 'env',
      },
      fetchImpl,
    );

    const response = await client.registerTournament({
      v: 1,
      uuid: 'uuid-1',
      name: 'Alpha Cup',
      owner: 'Alice',
      hashtag: 'IIDX',
      start: '2026-04-01',
      end: '2026-04-07',
      charts: [1, 2, 3],
    });

    expect(response).toEqual({
      status: 'created',
      publicId: 'public-created-id',
    });
  });

  it('lists public tournaments with query and cursor parameters', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(
        'https://catalog.example.test/api/public-tournaments?q=Alpha&cursor=cursor-1',
      );
      expect(init?.cache).toBe('no-store');

      return new Response(
        JSON.stringify({
          items: [
            {
              publicId: 'public-1',
              tournamentUuid: '11111111-1111-4111-8111-111111111111',
              name: 'Alpha Cup',
              owner: 'Alice',
              hashtag: 'IIDX',
              start: '2026-04-01',
              end: '2026-04-07',
              chartCount: 12,
              spChartCount: 7,
              dpChartCount: 5,
              chartPreview: [
                {
                  chartId: 1,
                  title: 'MAX 300',
                  playStyle: 'SP',
                  difficulty: 'ANOTHER',
                },
              ],
              createdAt: '2026-04-01T00:00:00.000Z',
            },
          ],
          nextCursor: 'cursor-2',
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
          },
        },
      );
    });
    const client = new FetchPublicCatalogClient(
      {
        apiBaseUrl: 'https://catalog.example.test/',
        source: 'env',
      },
      fetchImpl,
    );

    const response = await client.listPublicTournaments({
      query: ' Alpha ',
      cursor: 'cursor-1',
    });

    expect(response.items).toHaveLength(1);
    expect(response.items[0]?.publicId).toBe('public-1');
    expect(response.items[0]?.tournamentUuid).toBe(
      '11111111-1111-4111-8111-111111111111',
    );
    expect(response.items[0]?.spChartCount).toBe(7);
    expect(response.items[0]?.dpChartCount).toBe(5);
    expect(response.items[0]?.chartPreview).toEqual([
      {
        chartId: 1,
        title: 'MAX 300',
        playStyle: 'SP',
        difficulty: 'ANOTHER',
      },
    ]);
    expect(response.nextCursor).toBe('cursor-2');
  });

  it('rejects list responses with invalid chart preview entries', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          items: [
            {
              publicId: 'public-1',
              tournamentUuid: '11111111-1111-4111-8111-111111111111',
              name: 'Alpha Cup',
              owner: 'Alice',
              hashtag: 'IIDX',
              start: '2026-04-01',
              end: '2026-04-07',
              chartCount: 12,
              chartPreview: [{ chartId: 1, title: 'MAX 300', playStyle: 'SPL' }],
              createdAt: '2026-04-01T00:00:00.000Z',
            },
          ],
          nextCursor: null,
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
          },
        },
      ),
    );
    const client = new FetchPublicCatalogClient(
      {
        apiBaseUrl: 'https://catalog.example.test/',
        source: 'env',
      },
      fetchImpl,
    );

    await expect(client.listPublicTournaments()).rejects.toEqual(
      expect.objectContaining<Partial<PublicCatalogClientError>>({
        name: 'PublicCatalogClientError',
        kind: 'invalid_response',
      }),
    );
  });

  it('deletes public tournaments with the stored delete token', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(
        'https://catalog.example.test/api/public-tournaments/public-1',
      );
      expect(init?.method).toBe('DELETE');
      expect(init?.cache).toBe('no-store');
      expect(new Headers(init?.headers).get('X-Public-Catalog-Delete-Token')).toBe(
        'delete-token-1',
      );

      return new Response(null, { status: 204 });
    });
    const client = new FetchPublicCatalogClient(
      {
        apiBaseUrl: 'https://catalog.example.test/',
        source: 'env',
      },
      fetchImpl,
    );

    await expect(
      client.deletePublicTournament('public-1', 'delete-token-1'),
    ).resolves.toBeUndefined();
  });

  it('calls the configured fetch function without binding it to the client instance', async () => {
    const fetchImpl = vi.fn(function (this: unknown, input: RequestInfo | URL) {
      expect(this).toBeUndefined();
      expect(String(input)).toBe(
        'https://catalog.example.test/api/public-tournaments',
      );

      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [],
            nextCursor: null,
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
            },
          },
        ),
      );
    });
    const client = new FetchPublicCatalogClient(
      {
        apiBaseUrl: 'https://catalog.example.test/',
        source: 'env',
      },
      fetchImpl,
    );

    await expect(client.listPublicTournaments()).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it('accepts list items without style chart counts', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          items: [
            {
              publicId: 'public-legacy',
              tournamentUuid: '11111111-1111-4111-8111-111111111111',
              name: 'Legacy Cup',
              owner: 'Alice',
              hashtag: 'IIDX',
              start: '2026-04-01',
              end: '2026-04-07',
              chartCount: 12,
              createdAt: '2026-04-01T00:00:00.000Z',
            },
          ],
          nextCursor: null,
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
          },
        },
      ),
    );
    const client = new FetchPublicCatalogClient(
      {
        apiBaseUrl: 'https://catalog.example.test/',
        source: 'env',
      },
      fetchImpl,
    );

    await expect(client.listPublicTournaments()).resolves.toEqual({
      items: [
        {
          publicId: 'public-legacy',
          tournamentUuid: '11111111-1111-4111-8111-111111111111',
          name: 'Legacy Cup',
          owner: 'Alice',
          hashtag: 'IIDX',
          start: '2026-04-01',
          end: '2026-04-07',
          chartCount: 12,
          createdAt: '2026-04-01T00:00:00.000Z',
        },
      ],
      nextCursor: null,
    });
  });

  it('rejects list responses without a tournament uuid', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          items: [
            {
              publicId: 'public-1',
              name: 'Alpha Cup',
              owner: 'Alice',
              hashtag: 'IIDX',
              start: '2026-04-01',
              end: '2026-04-07',
              chartCount: 12,
              createdAt: '2026-04-01T00:00:00.000Z',
            },
          ],
          nextCursor: null,
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
          },
        },
      ),
    );
    const client = new FetchPublicCatalogClient(
      {
        apiBaseUrl: 'https://catalog.example.test/',
        source: 'env',
      },
      fetchImpl,
    );

    await expect(client.listPublicTournaments()).rejects.toEqual(
      expect.objectContaining<Partial<PublicCatalogClientError>>({
        name: 'PublicCatalogClientError',
        kind: 'invalid_response',
      }),
    );
  });

  it('throws a typed error when the payload endpoint returns an API error', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(
        'https://catalog.example.test/api/public-tournaments/public-404/payload',
      );

      return new Response(
        JSON.stringify({
          error: {
            code: 'NOT_FOUND',
            message: 'public tournament not found',
          },
        }),
        {
          status: 404,
          headers: {
            'Content-Type': 'application/json',
          },
        },
      );
    });
    const client = new FetchPublicCatalogClient(
      {
        apiBaseUrl: 'https://catalog.example.test/',
        source: 'env',
      },
      fetchImpl,
    );

    await expect(
      client.getPublicTournamentPayload('public-404'),
    ).rejects.toEqual(
      expect.objectContaining<Partial<PublicCatalogClientError>>({
        name: 'PublicCatalogClientError',
        status: 404,
        code: 'NOT_FOUND',
        message: 'public tournament not found',
      }),
    );
  });
});
