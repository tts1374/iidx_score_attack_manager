import { sha256Text, type ScoreAttackSong, type ScoreAttackSettingsUpdateRequest, type ScoreAttackTournamentCreateResponse } from '@iidx/shared';
import { describe, expect, it, vi } from 'vitest';
import { createWorkerHandler } from '../src/index.js';
import type { PublicCatalogEnv } from '../src/env.js';
import { createCorsHeaders } from '../src/cors.js';
import {
  D1ScoreAttackRepository, verifyAdminToken,
  type ScoreAttackRepository, type ScoreAttackTournamentRecord, type StoredScoreAttackTournament,
} from '../src/sa/repository.js';

const origin = 'https://example.com';
const id = 'd72c80e2-42ad-45c3-8422-f82457704c35';
const song = { title: ' Song ', playStyle: 'SP', difficulty: 'ANOTHER', level: '12', ruleType: 'ex_score', notes: 5000 };
const input = {
  id, title: ' Tournament ', hashtag: '#IIDX_SA', organizerName: ' Host ', ruleSummary: ' Rules ',
  startDate: '2026-02-01', endDate: '2026-02-28', songs: [song, { ...song, title: 'Second', chartId: 123, notes: null }],
};
const env = { DB: {} as D1Database, ALLOWED_ORIGINS: origin, RATE_LIMIT_SALT: 'test-salt' } satisfies PublicCatalogEnv;
const context = {} as ExecutionContext;

class MemoryRepository implements ScoreAttackRepository {
  records = new Map<string, StoredScoreAttackTournament>();
  async createTournamentWithSongs(record: ScoreAttackTournamentRecord, songs: ScoreAttackSong[]) {
    if (this.records.has(record.id)) return false;
    this.records.set(record.id, structuredClone({ record, songs }));
    return true;
  }
  async getTournamentById(key: string) { return this.records.get(key) ?? null; }
  async updateTournamentSettings(key: string, patch: ScoreAttackSettingsUpdateRequest, updatedAt: string) {
    const stored = this.records.get(key);
    if (!stored) return null;
    Object.assign(stored.record, patch, { updatedAt });
    return stored;
  }
}

function setup(repository: ScoreAttackRepository = new MemoryRepository()) {
  const handler = createWorkerHandler({
    createScoreAttackRepository: () => repository,
    now: () => new Date('2026-12-13T00:00:00Z'),
  });
  const call = (path = '/api/sa/tournaments', method = 'POST', body?: unknown, headers?: HeadersInit) => {
    const requestHeaders = new Headers({ Origin: origin, 'Content-Type': 'application/json' });
    new Headers(headers).forEach((value, key) => requestHeaders.set(key, value));
    return handler.fetch!(new Request(`https://api.example.com${path}`, {
      method, headers: requestHeaders, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }) as Request<unknown, IncomingRequestCfProperties>, env, context) as Promise<Response>;
  };
  const create = async () => {
    const response = await call(undefined, 'POST', input);
    return await response.json() as ScoreAttackTournamentCreateResponse;
  };
  return { call, create, repository, handler };
}

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('Vary')).toContain('Origin');
  expect(await response.json()).toMatchObject({ error: { code, message: expect.any(String) } });
}

describe('score attack tournament endpoints', () => {
  it('creates ordered songs, stores only a token hash, and returns safe DTOs for create/get/settings', async () => {
    const repository = new MemoryRepository();
    const { call } = setup(repository);
    const response = await call(undefined, 'POST', input);
    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    const body = await response.json() as ScoreAttackTournamentCreateResponse;
    expect(body.adminToken).toMatch(/^sa_adm_[0-9a-f]{32,}$/);
    expect(body.adminUrl).toBe(`/tournaments/${id}/admin#token=${body.adminToken}`);
    expect(body.tournament).toMatchObject({
      title: 'Tournament', hashtag: 'IIDX_SA', organizerName: 'Host', ruleSummary: 'Rules',
      isAcceptingSubmissions: true, isResultPublic: false,
    });
    expect(body.tournament.songs.map((s) => s.songOrder)).toEqual([0, 1]);
    expect(body.tournament.songs[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(body.tournament.songs.map((s) => s.id)).size).toBe(2);
    const stored = repository.records.get(id)!;
    expect(stored.record.adminTokenHash).toBe(await sha256Text(body.adminToken));
    expect(JSON.stringify(stored)).not.toContain(body.adminToken);
    expect(stored.record.createdAt).toBe('2026-12-13T00:00:00.000Z');
    expect(JSON.stringify(body.tournament)).not.toMatch(/adminToken|admin_token|createdAt|updatedAt/);
    const retrieved = await call(`/api/sa/tournaments/${id}`, 'GET');
    expect(retrieved.status).toBe(200);
    expect(await retrieved.json()).toEqual({ tournament: body.tournament });
    for (const patch of [{ isAcceptingSubmissions: false }, { isResultPublic: true }]) {
      const updated = await call(`/api/sa/tournaments/${id}/admin/settings`, 'PATCH', patch, { 'X-Admin-Token': body.adminToken });
      expect(updated.status).toBe(200);
      const serialized = await updated.text();
      expect(JSON.parse(serialized).tournament).toMatchObject(patch);
      expect(serialized).not.toMatch(/adminToken|admin_token/);
    }
    expect(repository.records.get(id)?.record).toMatchObject({ isAcceptingSubmissions: false, isResultPublic: true });
  });

  it('assigns omitted tournament ids and defaults optional text and numbers', async () => {
    const { call } = setup();
    const { id: _id, organizerName: _organizer, ruleSummary: _rule, ...rest } = input;
    const response = await call(undefined, 'POST', { ...rest, songs: [{ ...song, notes: undefined }] });
    expect(response.status).toBe(201);
    const body = await response.json() as ScoreAttackTournamentCreateResponse;
    expect(body.tournament).toMatchObject({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), organizerName: '', ruleSummary: '' });
    expect(body.tournament.songs[0]).toMatchObject({ chartId: null, notes: null });
  });

  it('accepts exact text, song-count, date, enum and numeric bounds', async () => {
    const { call } = setup();
    const response = await call(undefined, 'POST', {
      ...input, title: 'あ'.repeat(50), hashtag: '#'.concat('a'.repeat(50)), organizerName: 'a'.repeat(50), ruleSummary: 'a'.repeat(500),
      startDate: '2024-02-29', endDate: '2024-02-29',
      songs: Array.from({ length: 20 }, (_, i) => ({ ...song, title: 'a'.repeat(100), notes: i === 0 ? 1 : 5000,
        chartId: i === 0 ? 1 : null, playStyle: 'DP', difficulty: 'LEGGENDARIA', level: '1', ruleType: 'miss_count' })),
    });
    expect(response.status).toBe(201);
  });

  it.each([
    { id: 'invalid' }, { id: null }, { title: '' }, { title: 'x'.repeat(51) }, { title: 1 },
    { hashtag: '#' }, { hashtag: 'white space' }, { hashtag: 'line\nbreak' }, { hashtag: 'a'.repeat(51) },
    { organizerName: null }, { organizerName: 'a'.repeat(51) }, { ruleSummary: 'a'.repeat(501) },
    { startDate: '2026-03-01' }, { startDate: '2026-02-29' }, { endDate: '2026-04-31' }, { startDate: '2026-2-01' },
    { songs: [] }, { songs: null }, { songs: Array(21).fill(song) }, { songs: [null] },
    ...[{ notes: 0 }, { notes: 5001 }, { notes: 1.5 }, { chartId: 0 }, { chartId: 1.5 }, { chartId: '1' },
      { title: '' }, { title: 'a'.repeat(101) }, { playStyle: 'sp' }, { difficulty: 'OTHER' }, { level: '13' }, { level: '01' }, { ruleType: 'score' }]
      .map((patch) => ({ songs: [{ ...song, ...patch }] })),
  ])('rejects invalid creation fields %j', async (patch) => {
    await expectError(await setup().call(undefined, 'POST', { ...input, ...patch }), 400, 'VALIDATION_ERROR');
  });

  it.each([null, [], 'text', 42])('rejects non-object body %j', async (body) => {
    await expectError(await setup().call(undefined, 'POST', body), 400, 'VALIDATION_ERROR');
  });

  it('rejects duplicate ids without replacing the existing token or tournament', async () => {
    const { create, call } = setup();
    const original = await create();
    await expectError(await call(undefined, 'POST', { ...input, title: 'Replacement' }), 400, 'VALIDATION_ERROR');
    const response = await call(`/api/sa/tournaments/${id}`, 'GET');
    expect(await response.json()).toEqual({ tournament: original.tournament });
    expect((await call(`/api/sa/tournaments/${id}/admin/settings`, 'PATCH', { isResultPublic: true }, { 'X-Admin-Token': original.adminToken })).status).toBe(200);
  });

  it.each([undefined, '', 'wrong'])('rejects missing, empty and invalid admin token %j', async (token) => {
    const { create, call } = setup();
    await create();
    await expectError(await call(`/api/sa/tournaments/${id}/admin/settings`, 'PATCH', { isResultPublic: true },
      token === undefined ? {} : { 'X-Admin-Token': token }), 401, 'UNAUTHORIZED');
  });

  it('returns 404 for absent tournaments and routes', async () => {
    const { call } = setup();
    await expectError(await call(`/api/sa/tournaments/${id}`, 'GET'), 404, 'NOT_FOUND');
    await expectError(await call(`/api/sa/tournaments/${id}/admin/settings`, 'PATCH', {}, { 'X-Admin-Token': 'present' }), 404, 'NOT_FOUND');
    await expectError(await call('/api/sa/unknown', 'GET'), 404, 'NOT_FOUND');
  });

  it.each([{}, { other: true }, { isResultPublic: 'true' }, { isAcceptingSubmissions: 1 }, { isResultPublic: null },
    { isResultPublic: true, isAcceptingSubmissions: 'false' }, null, []])('rejects invalid settings %j', async (patch) => {
    const { call, create } = setup();
    const { adminToken } = await create();
    await expectError(await call(`/api/sa/tournaments/${id}/admin/settings`, 'PATCH', patch, { 'X-Admin-Token': adminToken }), 400, 'VALIDATION_ERROR');
  });

  it.each(['/api/sa/tournaments', `/api/sa/tournaments/${id}`, `/api/sa/tournaments/${id}/admin/settings`])('handles preflight and rejects other methods on %s', async (path) => {
    const { call } = setup();
    const preflight = await call(path, 'OPTIONS');
    expect(preflight.status).toBe(204);
    expect(await preflight.text()).toBe('');
    expect(preflight.headers.get('Cache-Control')).toBe('no-store');
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toBe('content-type, x-browser-id, x-admin-token');
    const rejected = await call(path, 'DELETE');
    expect(rejected.headers.get('Allow')).toBe(preflight.headers.get('Access-Control-Allow-Methods'));
    await expectError(rejected, 405, 'BAD_REQUEST');
    await expectError(await call(path, 'OPTIONS', undefined, { Origin: 'https://evil.example' }), 403, 'FORBIDDEN');
  });

  it.each(['https://evil.example', 'null', 'invalid', ''])('rejects disallowed origins %j', async (Origin) => {
    const response = await setup().call(undefined, 'POST', input, { Origin });
    expect(response.headers.has('Access-Control-Allow-Origin')).toBe(false);
    await expectError(response, 403, 'FORBIDDEN');
  });

  it('checks JSON type, malformed/empty JSON and both declared and streamed byte limits', async () => {
    const { handler, call, create } = setup();
    await expectError(await call(undefined, 'POST', input, { 'Content-Type': 'text/plain' }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    const raw = (body: string, headers: HeadersInit = {}) => handler.fetch!(new Request('https://api.example.com/api/sa/tournaments', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body,
    }) as Request<unknown, IncomingRequestCfProperties>, env, context) as Promise<Response>;
    await expectError(await raw('{'), 400, 'BAD_REQUEST');
    await expectError(await raw(''), 400, 'BAD_REQUEST');
    await expectError(await call(), 400, 'BAD_REQUEST');
    await expectError(await raw('{}', { 'content-length': '65537' }), 413, 'PAYLOAD_TOO_LARGE');
    await expectError(await raw('{}', { 'content-length': '-1' }), 400, 'BAD_REQUEST');
    await expectError(await raw('{}', { 'content-length': 'invalid' }), 400, 'BAD_REQUEST');
    await expectError(await raw(JSON.stringify('あ'.repeat(22000))), 413, 'PAYLOAD_TOO_LARGE');
    // Exactly 64 KiB is readable and then reaches field validation.
    await expectError(await raw('{}' + ' '.repeat(65534)), 400, 'VALIDATION_ERROR');
    const { adminToken } = await create();
    await expectError(await call(`/api/sa/tournaments/${id}/admin/settings`, 'PATCH', {},
      { 'X-Admin-Token': adminToken, 'Content-Type': 'text/plain' }), 415, 'UNSUPPORTED_MEDIA_TYPE');
  });

  it('returns a sanitized no-store error on repository failure', async () => {
    const repository = new MemoryRepository();
    repository.createTournamentWithSongs = async () => { throw new Error('sensitive database detail'); };
    const response = await setup(repository).call(undefined, 'POST', input);
    expect(await response.clone().text()).not.toContain('sensitive');
    await expectError(response, 500, 'INTERNAL_ERROR');
  });

  it('keeps legacy default CORS headers exactly unchanged', () => {
    expect(createCorsHeaders(origin).get('Access-Control-Allow-Headers')).toBe('content-type, x-public-catalog-delete-token');
  });
});

describe('D1 score attack repository SQL', () => {
  function mockD1() {
    const statements: { sql: string; values: unknown[] }[] = [];
    const first = vi.fn();
    const all = vi.fn().mockResolvedValue({ results: [] });
    const run = vi.fn().mockResolvedValue({ success: true });
    const batch = vi.fn().mockResolvedValue([]);
    const prepare = (sql: string) => {
      const statement = { sql: sql.replace(/\s+/g, ' ').trim(), values: [] as unknown[],
        bind(...values: unknown[]) { this.values = values; return this; }, first, all, run };
      statements.push(statement);
      return statement;
    };
    return { db: { prepare, batch } as unknown as D1Database, statements, first, all, run, batch };
  }
  const record: ScoreAttackTournamentRecord = {
    id, title: 'Tournament', hashtag: 'IIDX', startDate: '2026-01-01', endDate: '2026-12-31',
    adminTokenHash: 'a'.repeat(64), createdAt: 'created', updatedAt: 'updated', isAcceptingSubmissions: true, isResultPublic: false,
  };
  const songs: ScoreAttackSong[] = [{ ...song, playStyle: 'SP', difficulty: 'ANOTHER', ruleType: 'ex_score', id: 'song-a', songOrder: 99 }];

  it('batches parameterized inserts in tournament/song order with normalized song_order and hash only', async () => {
    const mock = mockD1();
    expect(await new D1ScoreAttackRepository(mock.db).createTournamentWithSongs(record, [...songs, { ...songs[0]!, id: 'song-b' }])).toBe(true);
    expect(mock.batch).toHaveBeenCalledOnce();
    expect(mock.batch.mock.calls[0]?.[0]).toEqual(mock.statements);
    expect(mock.statements[0]?.sql).toBe('INSERT INTO tournaments ( id, title, hashtag, organizer_name, rule_summary, start_date, end_date, admin_token_hash, is_accepting_submissions, is_result_public, created_at, updated_at ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    expect(mock.statements[0]?.values).toEqual([id, 'Tournament', 'IIDX', '', '', '2026-01-01', '2026-12-31', 'a'.repeat(64), 1, 0, 'created', 'updated']);
    expect(mock.statements[1]?.sql).toBe('INSERT INTO tournament_songs ( id, tournament_id, chart_id, song_order, title, play_style, difficulty, level, rule_type, notes, created_at ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    expect(mock.statements[1]?.values).toEqual(['song-a', id, null, 0, ' Song ', 'SP', 'ANOTHER', '12', 'ex_score', 5000, 'created']);
    expect(mock.statements[2]?.values[3]).toBe(1);
  });

  it('distinguishes duplicate tournament IDs from song collisions and other failures', async () => {
    const mock = mockD1();
    const repository = new D1ScoreAttackRepository(mock.db);
    mock.batch.mockRejectedValueOnce(new Error('D1_ERROR: UNIQUE constraint failed: tournaments.id: SQLITE_CONSTRAINT'));
    expect(await repository.createTournamentWithSongs(record, songs)).toBe(false);
    for (const message of ['UNIQUE constraint failed: tournament_songs.id', 'database unavailable']) {
      mock.batch.mockRejectedValueOnce(new Error(message));
      await expect(repository.createTournamentWithSongs(record, songs)).rejects.toThrow(message);
    }
  });

  it('maps stored credentials internally, orders songs and preserves omitted settings using COALESCE', async () => {
    const mock = mockD1();
    mock.first.mockResolvedValue({ id, title: 'Tournament', hashtag: 'IIDX', organizer_name: '', rule_summary: '',
      start_date: '2026-01-01', end_date: '2026-12-31', admin_token_hash: 'hash',
      is_accepting_submissions: 0, is_result_public: 1, created_at: 'created', updated_at: 'later' });
    mock.all.mockResolvedValue({ results: [{ id: 'song-a', chart_id: null, song_order: 0, title: 'Song', play_style: 'SP',
      difficulty: 'ANOTHER', level: '12', rule_type: 'ex_score', notes: null }] });
    const repository = new D1ScoreAttackRepository(mock.db);
    const result = await repository.updateTournamentSettings(id, { isAcceptingSubmissions: false }, 'later');
    expect(mock.statements[0]?.sql).toBe('UPDATE tournaments SET is_accepting_submissions = COALESCE(?, is_accepting_submissions), is_result_public = COALESCE(?, is_result_public), updated_at = ? WHERE id = ?');
    expect(mock.statements[0]?.values).toEqual([0, null, 'later', id]);
    expect(mock.run).toHaveBeenCalledOnce();
    expect(mock.statements[1]?.sql).toContain('FROM tournaments WHERE id = ?');
    expect(mock.statements[1]?.values).toEqual([id]);
    expect(mock.statements[2]?.sql).toContain('WHERE tournament_id = ? ORDER BY song_order ASC');
    expect(mock.statements[2]?.values).toEqual([id]);
    expect(result?.record).toMatchObject({ adminTokenHash: 'hash', isAcceptingSubmissions: false, isResultPublic: true });
    expect(result?.songs[0]).toMatchObject({ id: 'song-a', chartId: null, songOrder: 0, notes: null });
    mock.first.mockResolvedValue(null);
    expect(await repository.getTournamentById('absent')).toBeNull();
    await repository.updateTournamentSettings(id, { isResultPublic: false }, 'last');
    expect(mock.statements.at(-2)?.values).toEqual([null, 0, 'last', id]);
  });

  it('verifies SHA-256 hashes with differing values and lengths', async () => {
    const hash = await sha256Text('token');
    expect(await verifyAdminToken('token', hash)).toBe(true);
    for (const wrong of ['', hash.slice(1), hash + 'a', 'x' + hash.slice(1), hash.slice(0, -1) + 'x']) {
      expect(await verifyAdminToken('token', wrong)).toBe(false);
    }
    expect(await verifyAdminToken('other', hash)).toBe(false);
  });
});
