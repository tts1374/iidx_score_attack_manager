import type { DatabaseSync as SQLiteDatabase, SQLInputValue } from 'node:sqlite';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Text, type RankingResponse, type ScoreAttackSubmissionPayload, type ScoreAttackSubmissionResponse, type ScoreAttackTournamentCreateResponse, type ScoreAttackAdminSubmissionsResponse } from '@iidx/shared';
import { createWorkerHandler } from '../src/index.js';
import type { PublicCatalogEnv } from '../src/env.js';
import { buildRequestFingerprint } from '../src/rate-limit.js';
import { D1ScoreAttackRepository } from '../src/sa/repository.js';
import { sha256Hex, signOcrToken } from '../src/sa/ocr.js';

const ORIGIN = 'https://example.com';
const CLIENT_IP = '192.0.2.1';
const BROWSER = 'b47b3340-15ed-4ab7-a58f-67c6dd7079b4';
const OTHER = '224211e7-4ec0-43e3-a570-3101711938aa';
const THIRD = 'b3248e19-607b-42c4-9d05-7eb66c078234';
const WEBP = new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80]);
const JPEG = new Uint8Array([255, 216, 255, 224]);
const NOW = 1_800_000_000_000;
const SECRET = 'local-test-signing-secret';
// Vite 5 predates node:sqlite; load the Node 22 builtin outside Vite's resolver.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const databases: SQLiteDatabase[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

/** Executes the production repository SQL against the unchanged SQLite migration. */
function localD1(nullable = true) {
  const sqlite = new DatabaseSync(':memory:');
  databases.push(sqlite);
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(readFileSync(new URL('../migrations/0003_score_attack_core.sql', import.meta.url), 'utf8'));
  if (nullable) sqlite.exec(readFileSync(new URL('../migrations/0004_score_attack_nullable_ex_score.sql', import.meta.url), 'utf8'));
  const prepare = (sql: string) => {
    let values: SQLInputValue[] = [];
    return {
      bind(...input: SQLInputValue[]) { values = input; return this; },
      async first() { return sqlite.prepare(sql).get(...values) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...values), success: true }; },
      async run() { sqlite.prepare(sql).run(...values); return { success: true }; },
    };
  };
  const db = { prepare, async batch(statements: ReturnType<typeof prepare>[]) {
    sqlite.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.all());
      sqlite.exec('COMMIT');
      return results;
    } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } } as unknown as D1Database;
  return { db, sqlite };
}

async function setup(fetchImpl?: typeof fetch, nullable = true) {
  const { db, sqlite } = localD1(nullable);
  const repository = new D1ScoreAttackRepository(db);
  const objects = new Map<string, { bytes: ArrayBuffer; contentType: string }>();
  const put = vi.fn(async (key: string, bytes: Uint8Array, options: { httpMetadata: { contentType: string } }) => {
    if (objects.has(key)) return null;
    objects.set(key, { bytes: new Uint8Array(bytes).buffer, contentType: options.httpMetadata.contentType });
    return { key };
  });
  const get = vi.fn(async (key: string) => {
    const object = objects.get(key);
    return object ? { body: new Blob([object.bytes]).stream(), httpMetadata: { contentType: object.contentType } } : null;
  });
  const del = vi.fn(async (key: string) => { objects.delete(key); });
  const limitOcr = vi.fn<RateLimit['limit']>().mockResolvedValue({ success: true });
  const limitSubmissions = vi.fn<RateLimit['limit']>().mockResolvedValue({ success: true });
  const limitTournamentCreate = vi.fn<RateLimit['limit']>().mockResolvedValue({ success: true });
  const env: PublicCatalogEnv = { DB: db, ALLOWED_ORIGINS: ORIGIN, RATE_LIMIT_SALT: 'test-salt',
    SA_OCR_RATE_LIMIT: { limit: limitOcr }, SA_SUBMISSIONS_RATE_LIMIT: { limit: limitSubmissions },
    SA_TOURNAMENT_CREATE_RATE_LIMIT: { limit: limitTournamentCreate },
    EVIDENCE_BUCKET: { put, get, delete: del } as unknown as R2Bucket, OCR_SIGNING_SECRET: SECRET,
    ...(fetchImpl ? { GEMINI_API_KEY: 'mock-key' } : {}) };
  let nowMs = NOW;
  const handler = createWorkerHandler({ createScoreAttackRepository: () => repository,
    now: () => new Date(nowMs), ...(fetchImpl ? { fetchImpl } : {}) });
  const pending: Promise<unknown>[] = [];
  const waitUntil = vi.fn((promise: Promise<unknown>) => { pending.push(promise); });
  const context = { waitUntil } as unknown as ExecutionContext;
  const call = (path: string, method = 'GET', body?: BodyInit, extra: HeadersInit = {}, ctx: ExecutionContext = context) => {
    const headers = new Headers({ Origin: ORIGIN, 'CF-Connecting-IP': CLIENT_IP });
    new Headers(extra).forEach((v, k) => headers.set(k, v));
    return handler.fetch!(new Request(`https://api.example.com${path}`, { method, headers, ...(body === undefined ? {} : { body }) }) as Request<unknown, IncomingRequestCfProperties>, env, ctx) as Promise<Response>;
  };
  const create = async (title = 'Tournament') => {
    const response = await call('/api/sa/tournaments', 'POST', JSON.stringify({ title, hashtag: 'IIDX_SA', startDate: '2026-01-01', endDate: '2026-12-31',
      songs: [
        { title: 'EX song', playStyle: 'SP', difficulty: 'ANOTHER', level: '12', ruleType: 'ex_score', notes: 100 },
        { title: 'BP song', playStyle: 'DP', difficulty: 'HYPER', level: '10', ruleType: 'miss_count', notes: 200 },
        { title: 'Unknown notes', playStyle: 'SP', difficulty: 'NORMAL', level: '5', ruleType: 'ex_score', notes: null },
      ] }), { 'Content-Type': 'application/json' });
    expect(response.status).toBe(201);
    return await response.json() as ScoreAttackTournamentCreateResponse;
  };
  const created = await create();
  const tournament = created.tournament;
  const base = `/api/sa/tournaments/${tournament.id}`;
  const admin = { 'X-Admin-Token': created.adminToken };
  const payload: ScoreAttackSubmissionPayload = { songId: tournament.songs[0]!.id, djName: ' DJ ', exScore: 190, missCount: 5, isManualEdited: false, ocrStatus: 'manual' };
  const form = (p: unknown = payload, bytes = WEBP, mime = 'image/webp') => {
    const form = new FormData();
    form.set('image', new Blob([new Uint8Array(bytes).buffer], { type: mime }), 'result');
    form.set('payload', JSON.stringify(p));
    return form;
  };
  const submit = (patch: Partial<ScoreAttackSubmissionPayload> = {}, browser = BROWSER, bytes = WEBP, mime = 'image/webp', ctx = context) =>
    call(`${base}/submissions`, 'POST', form({ ...payload, ...patch }, bytes, mime), { 'X-Browser-Id': browser }, ctx);
  const review = (id: string, patch: unknown, token = admin) => call(`${base}/admin/submissions/${id}`, 'PATCH', JSON.stringify(patch), { ...token, 'Content-Type': 'application/json' });
  const token = async (patch: { bytes?: Uint8Array; exScore?: number; missCount?: number; nowMs?: number } = {}) => signOcrToken({
    imageSha256: await sha256Hex(patch.bytes ?? WEBP), exScore: patch.exScore ?? 190, missCount: patch.missCount ?? 5 }, SECRET, { nowMs: patch.nowMs ?? NOW });
  const next = () => { nowMs += 1000; };
  return { db, sqlite, repository, env, objects, put, get, del, call, create, created, tournament, base, admin, payload, form, submit, review, token, next, waitUntil, pending,
    limitOcr, limitSubmissions, limitTournamentCreate };
}

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toMatchObject({ error: { code, message: expect.any(String) } });
}

describe('submission guards and persistence', () => {
  it('preserves existing scores, indexes and relationships during migration 0004', async () => {
    const s = await setup(undefined, false);
    expect((await s.submit()).status).toBe(201);
    s.sqlite.exec(readFileSync(new URL('../migrations/0004_score_attack_nullable_ex_score.sql', import.meta.url), 'utf8'));
    expect(s.sqlite.prepare('SELECT ex_score FROM submissions').get()?.ex_score).toBe(190);
    const indexes = s.sqlite.prepare("PRAGMA index_list('submissions')").all().map(row => row.name);
    expect(indexes).toContain('idx_sa_submissions_ranking');
    expect(indexes).toContain('idx_sa_submissions_admin_review');
    expect(s.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(s.sqlite.prepare("PRAGMA foreign_key_list('submissions')").all()).toHaveLength(2);
    expect((await s.submit({ exScore: null, missCount: null, ocrStatus: 'failed' })).status).toBe(200);
  });
  it.each([false, true])('approves review defaults with optional organizer correction (%s)', async corrected => {
    const s = await setup();
    const response = await s.submit({ ocrStatus: 'mismatch', missCount: null });
    const body = await response.json() as ScoreAttackSubmissionResponse;
    expect(body.submission).toMatchObject({ status: 'needs_review', exScore: 190, missCount: null });
    expect((await s.review(body.submission.id, { status: 'approved', ...(corrected ? { exScore: 180 } : {}) })).status).toBe(200);
    expect((await s.repository.getSubmissionById(s.tournament.id, body.submission.id))?.exScore).toBe(corrected ? 180 : 190);
  });
  it('keeps image-only submissions unapproved until the organizer supplies scores', async () => {
    const s = await setup();
    const response = await s.submit({ exScore: null, missCount: null, ocrStatus: 'failed' });
    expect(response.status).toBe(201);
    const body = await response.json() as ScoreAttackSubmissionResponse;
    expect(body.submission).toMatchObject({ exScore: null, status: 'needs_review', ocrVerified: false });
    expect(body.sharePayload.scoreText).not.toContain('null');
    await expectError(await s.review(body.submission.id, { status: 'approved' }), 400, 'VALIDATION_ERROR');
    expect((await s.review(body.submission.id, { status: 'approved', exScore: 180 })).status).toBe(200);
    s.next();
    const second = await s.submit({ exScore: null, missCount: null, ocrStatus: 'failed' });
    const imageOnly = await second.json() as ScoreAttackSubmissionResponse;
    expect((await s.review(imageOnly.submission.id, { status: 'rejected' })).status).toBe(200);
    const bpImage = await s.submit({ songId: s.tournament.songs[1]!.id, exScore: null, missCount: null, ocrStatus: 'failed' });
    expect(bpImage.status).toBe(201);
    const bp = await bpImage.json() as ScoreAttackSubmissionResponse;
    await expectError(await s.review(bp.submission.id, { status: 'approved', exScore: 180 }), 400, 'VALIDATION_ERROR');
    expect((await s.review(bp.submission.id, { status: 'approved', exScore: 180, missCount: 5 })).status).toBe(200);
  });
  it('submits manually without a Gemini key and formats the shared contract', async () => {
    const s = await setup();
    expect(s.env.GEMINI_API_KEY).toBeUndefined();
    const response = await s.submit();
    expect(response.status).toBe(201);
    const body = await response.json() as ScoreAttackSubmissionResponse;
    expect(body).toMatchObject({ submission: { djName: 'DJ', status: 'needs_review', ocrVerified: false, isUpdated: false },
      sharePayload: { hashtag: 'IIDX_SA', songTitle: 'EX song (SPA ☆12)', scoreText: 'EX SCORE 190 (MAX-10 / AAA+12)', resultUrl: `/tournaments/${s.tournament.id}/results` } });
    expect(s.put).toHaveBeenCalledOnce();
    expect(await s.repository.getSubmissionByUniqueKey(s.tournament.id, s.payload.songId, BROWSER)).toMatchObject({ exScore: 190, browserId: BROWSER });
    expect(JSON.stringify(body)).not.toMatch(/browserId|browser_id|imageKey|adminToken/);
  });

  it.each([{ exScore: 201 }, { missCount: 101 }, { exScore: 10001, unknownNotes: true }, { missCount: 5001, unknownNotes: true }])('rejects the first bounds guard before R2/D1 writes %j', async ({ unknownNotes, ...patch }) => {
    const s = await setup();
    const response = await s.submit({ ...patch, ...(unknownNotes ? { songId: s.tournament.songs[2]!.id } : {}) });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', details: { reason: 'OUT_OF_RANGE' } } });
    expect(s.put).not.toHaveBeenCalled();
    expect(s.sqlite.prepare('SELECT COUNT(*) AS n FROM submissions').get()?.n).toBe(0);
  });

  it('requires BP for a miss-count song and validates membership', async () => {
    const s = await setup();
    await expectError(await s.submit({ songId: s.tournament.songs[1]!.id, missCount: null }), 400, 'VALIDATION_ERROR');
    const other = await s.create('Other');
    for (const songId of ['missing', other.tournament.songs[0]!.id]) await expectError(await s.submit({ songId }), 404, 'NOT_FOUND');
    expect(s.put).not.toHaveBeenCalled();
  });

  it('auto-approves only an exact OCR token, allowing environment and option changes', async () => {
    const s = await setup();
    const response = await s.submit({ ocrStatus: 'verified', ocrToken: await s.token(), playEnv: 'INF', playOption: 'RANDOM' });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ submission: { status: 'approved', ocrVerified: true, playEnv: 'INF', playOption: 'RANDOM' } });
  });

  it.each(['missing', 'tampered', 'expired', 'different-image', 'changed-score', 'changed-miss', 'manual-edit', 'mismatch', 'failed', 'rate_limited', 'manual'] as const)('requires review for %s', async (kind) => {
    const s = await setup();
    const patch: Partial<ScoreAttackSubmissionPayload> = { ocrStatus: 'verified', ocrToken: await s.token() };
    if (kind === 'missing') delete patch.ocrToken;
    if (kind === 'tampered') patch.ocrToken = `${patch.ocrToken!.slice(0, -5)}AAAAA`;
    if (kind === 'expired') patch.ocrToken = await s.token({ nowMs: NOW - 900000 });
    if (kind === 'different-image') patch.ocrToken = await s.token({ bytes: JPEG });
    if (kind === 'changed-score') patch.exScore = 191;
    if (kind === 'changed-miss') patch.missCount = 6;
    if (kind === 'manual-edit') patch.isManualEdited = true;
    if (['mismatch', 'failed', 'rate_limited', 'manual'].includes(kind)) patch.ocrStatus = kind as ScoreAttackSubmissionPayload['ocrStatus'];
    const response = await s.submit(patch);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ submission: { status: 'needs_review', ocrVerified: false } });
  });

  it('atomically replaces the unique submission, preserves initial fields, resets review and deletes the previous image through waitUntil', async () => {
    const s = await setup();
    const first = await (await s.submit()).json() as ScoreAttackSubmissionResponse;
    const original = await s.repository.getSubmissionByUniqueKey(s.tournament.id, s.payload.songId, BROWSER);
    await s.review(first.submission.id, { status: 'approved', reviewNote: 'checked' });
    s.next();
    const response = await s.submit({ exScore: 180 }, BROWSER, JPEG, 'image/jpeg');
    expect(response.status).toBe(200);
    const body = await response.json() as ScoreAttackSubmissionResponse;
    expect(body.submission).toMatchObject({ id: first.submission.id, isUpdated: true, exScore: 180, status: 'needs_review' });
    const row = await s.repository.getSubmissionByUniqueKey(s.tournament.id, s.payload.songId, BROWSER);
    expect(row).toMatchObject({ id: original!.id, submittedAt: original!.submittedAt, reviewNote: null, reviewedAt: null });
    expect(row!.imageKey).toMatch(/\.jpg$/);
    expect(s.sqlite.prepare('SELECT COUNT(*) AS n FROM submissions').get()?.n).toBe(1);
    expect(s.waitUntil).toHaveBeenCalledOnce();
    await Promise.all(s.pending);
    expect(s.del).toHaveBeenCalledWith(original!.imageKey);
    expect(s.objects.size).toBe(1);
  });

  it('cleans newly uploaded evidence if D1 fails and tolerates cleanup errors', async () => {
    const s = await setup();
    vi.spyOn(s.repository, 'upsertSubmission').mockRejectedValue(new Error('private D1 detail'));
    await expectError(await s.submit(), 500, 'INTERNAL_ERROR');
    expect(s.del).toHaveBeenCalledOnce();
    expect(s.objects.size).toBe(0);
    s.del.mockRejectedValueOnce(new Error('private R2 detail'));
    await expectError(await s.submit(), 500, 'INTERNAL_ERROR');
  });

  it('keeps evidence safe when two uploads use the same millisecond and a replacement fails', async () => {
    const s = await setup();
    const first = await (await s.submit()).json() as ScoreAttackSubmissionResponse;
    const oldKey = [...s.objects.keys()][0]!;
    vi.spyOn(s.repository, 'upsertSubmission').mockRejectedValueOnce(new Error('D1 failed'));
    await expectError(await s.submit({ exScore: 180 }), 500, 'INTERNAL_ERROR');
    expect(s.objects.has(oldKey)).toBe(true);
    expect(s.del).not.toHaveBeenCalledWith(oldKey);
    const response = await s.submit({ exScore: 180 });
    expect(response.status).toBe(200);
    const replacement = await response.json() as ScoreAttackSubmissionResponse;
    expect(replacement.submission.id).toBe(first.submission.id);
    expect(replacement.submission.imageUrl).not.toBe(first.submission.imageUrl);
    expect(s.put.mock.calls[1]![2]).toMatchObject({ onlyIf: expect.any(Headers) });
    await Promise.all(s.pending);
    expect(s.objects.size).toBe(1);
  });

  it('does not write D1 on R2 failure and deletes old evidence without an execution context', async () => {
    const s = await setup();
    s.put.mockRejectedValueOnce(new Error('private storage detail'));
    await expectError(await s.submit(), 500, 'INTERNAL_ERROR');
    expect(s.sqlite.prepare('SELECT COUNT(*) AS n FROM submissions').get()?.n).toBe(0);
    await s.submit();
    s.next();
    s.del.mockRejectedValueOnce(new Error('delete failure'));
    expect((await s.submit({}, BROWSER, WEBP, 'image/webp', {} as ExecutionContext)).status).toBe(200);
    expect(s.waitUntil).not.toHaveBeenCalled();
  });

  it('rejects a closed or missing tournament', async () => {
    const s = await setup();
    await s.repository.updateTournamentSettings(s.tournament.id, { isAcceptingSubmissions: false }, new Date(NOW).toISOString());
    await expectError(await s.submit(), 403, 'FORBIDDEN');
    await expectError(await s.call('/api/sa/tournaments/missing/submissions', 'POST', s.form(), { 'X-Browser-Id': BROWSER }), 404, 'NOT_FOUND');
    expect(s.put).not.toHaveBeenCalled();
  });

  it.each(['', 'bad', 'b47b3340-15ed-4ab7-a58f-67c6dd7079b4extra'])('rejects invalid browser identity %j', async (browser) => {
    const s = await setup();
    await expectError(await s.submit({}, browser), 400, 'BAD_REQUEST');
  });

  it('rejects a missing browser header and unavailable evidence configuration before storage writes', async () => {
    const s = await setup();
    await expectError(await s.call(`${s.base}/submissions`, 'POST', s.form()), 400, 'BAD_REQUEST');
    delete s.env.OCR_SIGNING_SECRET;
    await expectError(await s.submit(), 500, 'INTERNAL_ERROR');
    s.env.OCR_SIGNING_SECRET = SECRET;
    delete s.env.EVIDENCE_BUCKET;
    await expectError(await s.submit(), 500, 'INTERNAL_ERROR');
    expect(s.put).not.toHaveBeenCalled();
  });

  it.each([
    { djName: '' }, { djName: ' '.repeat(3) }, { djName: '😀'.repeat(13) }, { djName: 5 },
    { playEnv: 'PS2' }, { playOption: 'OFF' }, { exScore: null }, { exScore: '190' }, { exScore: -1 },
    { missCount: 1.5 }, { pgreat: -1 }, { great: '5' }, { bad: [] }, { poor: false },
    { ocrExScore: -1 }, { ocrMissCount: {} }, { isManualEdited: 1 }, { ocrStatus: 'unknown' }, { ocrToken: null }, { unknown: true },
  ])('strictly validates payload fields %j', async (patch) => {
    const s = await setup();
    await expectError(await s.call(`${s.base}/submissions`, 'POST', s.form({ ...s.payload, ...patch }), { 'X-Browser-Id': BROWSER }), 400, 'VALIDATION_ERROR');
    expect(s.put).not.toHaveBeenCalled();
  });

  it('accepts Unicode name boundaries, optional nulls, numeric boundaries, and no notes', async () => {
    const s = await setup();
    expect((await s.submit({ djName: ' 😀'.trim().repeat(12), exScore: 200, missCount: 100, pgreat: 0, playEnv: null, playOption: null })).status).toBe(201);
    s.next();
    expect((await s.submit({ songId: s.tournament.songs[2]!.id, exScore: 10000, missCount: 5000 })).status).toBe(201);
    const result = await (await s.submit({ exScore: 0, missCount: null }, OTHER)).json() as ScoreAttackSubmissionResponse;
    expect(result.submission.exScore).toBe(0);
  });

  it('bounds actual multipart reads regardless of Content-Length', async () => {
    const s = await setup();
    for (const length of [undefined, '1', String(2 * 1024 * 1024 + 64 * 1024 + 1)]) {
      await expectError(await s.call(`${s.base}/submissions`, 'POST', new Blob([new Uint8Array(2 * 1024 * 1024 + 64 * 1024 + 1)]),
        { 'X-Browser-Id': BROWSER, 'Content-Type': 'multipart/form-data; boundary=x', ...(length ? { 'Content-Length': length } : {}) }), 413, 'PAYLOAD_TOO_LARGE');
    }
    const bytes = new Uint8Array(2 * 1024 * 1024); bytes.set(WEBP);
    expect((await s.submit({}, BROWSER, bytes)).status).toBe(201);
    await expectError(await s.submit({}, OTHER, new Uint8Array(2 * 1024 * 1024 + 1)), 413, 'PAYLOAD_TOO_LARGE');
  });

  it('rejects malformed forms, payloads, duplicate fields, image signatures and MIME types', async () => {
    const s = await setup();
    await expectError(await s.call(`${s.base}/submissions`, 'POST', '{}', { 'X-Browser-Id': BROWSER, 'Content-Type': 'application/json' }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    await expectError(await s.call(`${s.base}/submissions`, 'POST', 'invalid', { 'X-Browser-Id': BROWSER, 'Content-Type': 'multipart/form-data' }), 400, 'BAD_REQUEST');
    await expectError(await s.call(`${s.base}/submissions`, 'POST', s.form(), { 'X-Browser-Id': BROWSER, 'Content-Length': '-1' }), 400, 'BAD_REQUEST');
    for (const [bytes, mime] of [[WEBP, 'image/jpeg'], [JPEG, 'image/webp'], [new Uint8Array([137, 80, 78, 71]), 'image/png'], [WEBP.subarray(0, 11), 'image/webp']] as const) {
      await expectError(await s.submit({}, BROWSER, bytes, mime), 415, 'UNSUPPORTED_MEDIA_TYPE');
    }
    await expectError(await s.submit({}, BROWSER, new Uint8Array()), 400, 'BAD_REQUEST');
    for (const value of [null, [], 2, 'bad']) await expectError(await s.call(`${s.base}/submissions`, 'POST', s.form(value), { 'X-Browser-Id': BROWSER }), 400, 'VALIDATION_ERROR');
    const missing = s.form(); missing.delete('image');
    await expectError(await s.call(`${s.base}/submissions`, 'POST', missing, { 'X-Browser-Id': BROWSER }), 400, 'BAD_REQUEST');
    const bad = s.form(); bad.set('payload', '{');
    await expectError(await s.call(`${s.base}/submissions`, 'POST', bad, { 'X-Browser-Id': BROWSER }), 400, 'VALIDATION_ERROR');
    const duplicate = s.form(); duplicate.append('payload', '{}');
    await expectError(await s.call(`${s.base}/submissions`, 'POST', duplicate, { 'X-Browser-Id': BROWSER }), 400, 'VALIDATION_ERROR');
  });
});

describe('organizer images and review', () => {
  it('serves organizer images, denies missing/wrong/cross-tournament tokens, and reports expiry', async () => {
    const s = await setup();
    const body = await (await s.submit()).json() as ScoreAttackSubmissionResponse;
    const path = body.submission.imageUrl!;
    for (const headers of [{}, { 'X-Admin-Token': '' }, { 'X-Admin-Token': 'wrong' }, { 'X-Admin-Token': (await s.create('Other')).adminToken }]) {
      await expectError(await s.call(path, 'GET', undefined, headers), 403, 'FORBIDDEN');
    }
    const response = await s.call(path, 'GET', undefined, s.admin);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/webp');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(WEBP);
    s.objects.clear();
    await expectError(await s.call(path, 'GET', undefined, s.admin), 404, 'IMAGE_EXPIRED');
    await expectError(await s.call('/api/sa/images/submissions/missing/song/file.webp', 'GET', undefined, s.admin), 403, 'FORBIDDEN');
  });

  it.each(['submissions/t/song/..%2Ffile.webp', 'submissions/t//file.webp', 'other/t/song/file.webp', 'submissions/t/song/%252e%252e', 'submissions/t/song/a%5Cb.webp', '%'])('rejects unsafe image keys %s', async (path) => {
    const s = await setup();
    await expectError(await s.call(`/api/sa/images/${path}`, 'GET', undefined, s.admin), 403, 'FORBIDDEN');
    expect(s.get).not.toHaveBeenCalled();
  });

  it('lists global counts with filtered items and never exposes browser identity', async () => {
    const s = await setup();
    const first = await (await s.submit()).json() as ScoreAttackSubmissionResponse;
    s.next();
    await s.submit({ songId: s.tournament.songs[1]!.id }, OTHER);
    s.next();
    const last = await (await s.submit({}, THIRD)).json() as ScoreAttackSubmissionResponse;
    await s.review(first.submission.id, { status: 'approved' });
    await s.review(last.submission.id, { status: 'rejected' });
    const response = await s.call(`${s.base}/admin/submissions`, 'GET', undefined, s.admin);
    const body = await response.json() as ScoreAttackAdminSubmissionsResponse;
    expect(body.counts).toEqual({ total: 3, approved: 1, needsReview: 1, rejected: 1 });
    expect(body.items.map((x) => x.id)).toEqual([last.submission.id, expect.any(String), first.submission.id]);
    expect(JSON.stringify(body)).not.toMatch(/browserId|browser_id|imageKey|imageSha256|adminToken/);
    expect(body.items.every((x) => x.imageUrl?.startsWith('/api/sa/images/'))).toBe(true);
    for (const [query, count] of [['status=approved', 1], [`songId=${s.payload.songId}`, 2], [`status=needs_review&songId=${s.payload.songId}`, 0]] as const) {
      const filtered = await (await s.call(`${s.base}/admin/submissions?${query}`, 'GET', undefined, s.admin)).json() as ScoreAttackAdminSubmissionsResponse;
      expect(filtered.counts).toEqual(body.counts);
      expect(filtered.items).toHaveLength(count);
    }
    await expectError(await s.call(`${s.base}/admin/submissions?status=bad`, 'GET', undefined, s.admin), 400, 'VALIDATION_ERROR');
  });

  it('approves, corrects or excludes submissions with review timestamps and bounds enforcement', async () => {
    const s = await setup();
    const body = await (await s.submit({ ocrStatus: 'verified', ocrToken: await s.token() })).json() as ScoreAttackSubmissionResponse;
    const id = body.submission.id;
    for (const status of ['approved', 'rejected']) {
      const response = await s.review(id, { status, reviewNote: '😀'.repeat(200) });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ submission: { status, reviewedAt: new Date(NOW).toISOString(), ocrVerified: true } });
    }
    const response = await s.review(id, { status: 'approved', exScore: 180, missCount: null, reviewNote: 'corrected' });
    expect(await response.json()).toMatchObject({ submission: { exScore: 180, missCount: null, ocrVerified: false } });
    for (const patch of [{ exScore: 201 }, { missCount: 101 }, { exScore: null }, { status: 'needs_review' }, { reviewNote: 'x'.repeat(201) }, { reviewNote: null }, { exScore: -1 }, { missCount: -1 }, { unknown: true }]) {
      await expectError(await s.review(id, { status: 'approved', ...patch }), 400, 'VALIDATION_ERROR');
    }
    const bp = await (await s.submit({ songId: s.tournament.songs[1]!.id })).json() as ScoreAttackSubmissionResponse;
    await expectError(await s.review(bp.submission.id, { status: 'approved', missCount: null }), 400, 'VALIDATION_ERROR');
    expect((await s.repository.getSubmissionById(s.tournament.id, id))?.exScore).toBe(180);
  });

  it('requires admin tokens and prevents cross-tournament review', async () => {
    const s = await setup();
    const body = await (await s.submit()).json() as ScoreAttackSubmissionResponse;
    for (const token of [{}, { 'X-Admin-Token': 'wrong' }]) {
      await expectError(await s.call(`${s.base}/admin/submissions`, 'GET', undefined, token), 401, 'UNAUTHORIZED');
      await expectError(await s.review(body.submission.id, { status: 'approved' }, token as typeof s.admin), 401, 'UNAUTHORIZED');
    }
    const other = await s.create('Other');
    await expectError(await s.call(`/api/sa/tournaments/${other.tournament.id}/admin/submissions/${body.submission.id}`, 'PATCH', JSON.stringify({ status: 'approved' }), { 'X-Admin-Token': other.adminToken, 'Content-Type': 'application/json' }), 404, 'NOT_FOUND');
    await expectError(await s.review('missing', { status: 'approved' }), 404, 'NOT_FOUND');
    await expectError(await s.call('/api/sa/tournaments/missing/admin/submissions', 'GET', undefined, s.admin), 404, 'NOT_FOUND');
  });
});

describe('results and route integration', () => {
  it('enforces public visibility or organizer preview and excludes unapproved entries', async () => {
    const s = await setup();
    const approved = await (await s.submit()).json() as ScoreAttackSubmissionResponse;
    await s.review(approved.submission.id, { status: 'approved' });
    await s.submit({}, OTHER);
    const rejected = await (await s.submit({}, THIRD)).json() as ScoreAttackSubmissionResponse;
    await s.review(rejected.submission.id, { status: 'rejected' });
    for (const headers of [{}, { 'X-Admin-Token': 'bad' }, { 'X-Admin-Token': (await s.create('Other')).adminToken }]) {
      await expectError(await s.call(`${s.base}/results`, 'GET', undefined, headers), 403, 'RESULTS_NOT_PUBLIC');
    }
    const preview = await s.call(`${s.base}/results`, 'GET', undefined, s.admin);
    expect(preview.status).toBe(200);
    await s.repository.updateTournamentSettings(s.tournament.id, { isResultPublic: true }, new Date(NOW).toISOString());
    const response = await s.call(`${s.base}/results`);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(BROWSER);
    expect(text).not.toMatch(/browser_id|imageUrl|imageKey|adminTokenHash|reviewNote/);
    const body = JSON.parse(text) as RankingResponse;
    expect(body.tournament).toMatchObject({ participantCount: 1, approvedSubmissionCount: 1 });
    expect(body.overallRanking).toHaveLength(1);
    expect(body.overallRanking[0]).toMatchObject({ participatedSongs: 1, browserIdHash: sha256Text(BROWSER).slice(0, 8), totalExScore: 190, totalNotes: 100, maxDiff: -10, diffFromAbove: null });
    expect(body.songRankings[0]?.entries).toHaveLength(1);
    await expectError(await s.call('/api/sa/tournaments/missing/results'), 404, 'NOT_FOUND');
  });

  it('ranks mixed EX/BP rules with competition ties, arrival order, and MAX/AAA/difference calculations', async () => {
    const s = await setup();
    const approve = async (patch: Partial<ScoreAttackSubmissionPayload>, browser: string) => {
      const body = await (await s.submit(patch, browser)).json() as ScoreAttackSubmissionResponse;
      await s.review(body.submission.id, { status: 'approved' }); s.next();
      return body.submission.id;
    };
    const exFirst = await approve({ exScore: 190 }, BROWSER);
    const exSecond = await approve({ exScore: 190 }, OTHER);
    await approve({ exScore: 180 }, THIRD);
    const bp = s.tournament.songs[1]!.id;
    await approve({ songId: bp, exScore: 300, missCount: 5 }, BROWSER);
    await approve({ songId: bp, exScore: 300, missCount: 5 }, OTHER);
    await approve({ songId: bp, exScore: 310, missCount: 6 }, THIRD);
    const body = await (await s.call(`${s.base}/results`, 'GET', undefined, s.admin)).json() as RankingResponse;
    const ex = body.songRankings[0]!;
    expect(ex.song).toMatchObject({ maxScore: 200, aaaThreshold: 178 });
    expect(ex.entries.map((e) => e.rank)).toEqual([1, 1, 3]);
    expect(ex.entries.map((e) => e.submissionId).slice(0, 2)).toEqual([exFirst, exSecond]);
    expect(ex.entries.map((e) => e.diffFromAbove)).toEqual([null, 0, -10]);
    expect(ex.entries[0]).toMatchObject({ maxDiff: -10, aaaDiff: 12, rankGrade: 'AAA' });
    expect(body.songRankings[1]!.entries.map((e) => e.rank)).toEqual([1, 1, 3]);
    expect(body.songRankings[1]!.entries.map((e) => e.diffFromAbove)).toEqual([null, 0, 1]);
    expect(body.overallRanking.map((e) => e.rank)).toEqual([1, 1, 1]);
    expect(body.overallRanking.map((e) => e.browserIdHash)).toEqual([BROWSER, OTHER, THIRD].map((b) => sha256Text(b).slice(0, 8)));
    expect(body.overallRanking[0]).toMatchObject({ totalExScore: 490, totalNotes: 300, maxDiff: -110 });
    expect(body.overallRanking[0]!.songBreakdown.map((e) => e.songId)).toEqual(s.tournament.songs.slice(0, 2).map((song) => song.id));
    // Same BP is EX-desc ordered; only equal BP+EX shares the competition rank.
    const previous = await s.repository.getSubmissionByUniqueKey(s.tournament.id, bp, OTHER);
    await s.review(previous!.id, { status: 'approved', exScore: 290 });
    const next = await (await s.call(`${s.base}/results`, 'GET', undefined, s.admin)).json() as RankingResponse;
    expect(next.songRankings[1]!.entries.map((e) => e.rank)).toEqual([1, 2, 3]);
    expect(next.songRankings[1]!.entries.map((e) => e.diffFromAbove)).toEqual([null, 0, 1]);
  });

  it('handles missing notes, empty results and overall participation tie-breaks', async () => {
    const s = await setup();
    const empty = await (await s.call(`${s.base}/results`, 'GET', undefined, s.admin)).json() as RankingResponse;
    expect(empty.overallRanking).toEqual([]);
    for (const [browser, songId, score] of [[BROWSER, s.payload.songId, 100], [BROWSER, s.tournament.songs[2]!.id, 100], [OTHER, s.payload.songId, 200]] as const) {
      const sub = await (await s.submit({ songId, exScore: score }, browser)).json() as ScoreAttackSubmissionResponse;
      await s.review(sub.submission.id, { status: 'approved' }); s.next();
    }
    const body = await (await s.call(`${s.base}/results`, 'GET', undefined, s.admin)).json() as RankingResponse;
    expect(body.overallRanking.map((e) => e.participatedSongs)).toEqual([2, 1]);
    expect(body.overallRanking.map((e) => e.rank)).toEqual([1, 2]);
    expect(body.overallRanking[0]).toMatchObject({ totalNotes: null, maxDiff: null });
    expect(body.songRankings[2]!.song).toMatchObject({ maxScore: null, aaaThreshold: null });
    expect(body.songRankings[2]!.entries[0]).toMatchObject({ maxDiff: null, aaaDiff: null, rankGrade: null });
  });

  it('uses independent rate limiters through tournament creation, OCR and signed submission', async () => {
    const extracted = { exScore: 190, missCount: 5, pgreat: 90, great: 10, bad: 2, poor: 3, detectedSide: '2P', detectedEnv: 'INF', playOption: 'MIRROR', confidence: 'high' };
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(extracted) }] } }] }));
    const s = await setup(fetchImpl);
    const key = buildRequestFingerprint(new Request('https://api.example.com', {
      headers: { 'CF-Connecting-IP': CLIENT_IP },
    }), s.env.RATE_LIMIT_SALT);
    expect(s.limitTournamentCreate.mock.calls).toEqual([[{ key }]]);
    expect(s.limitOcr).not.toHaveBeenCalled();
    const form = s.form(); form.delete('payload'); form.set('songId', s.payload.songId);
    const response = await s.call('/api/sa/ocr', 'POST', form, { 'X-Browser-Id': BROWSER });
    expect(response.status).toBe(200);
    expect(s.limitOcr.mock.calls).toEqual([[{ key }]]);
    expect(s.limitSubmissions).not.toHaveBeenCalled();
    const ocr = await response.json() as { ocrToken: string };
    expect(ocr.ocrToken).toBeTypeOf('string');
    expect(await (await s.submit({ ocrStatus: 'verified', ocrToken: ocr.ocrToken })).json()).toMatchObject({ submission: { status: 'approved' } });
    expect(s.limitSubmissions.mock.calls).toEqual([[{ key }]]);
    extracted.exScore = 202; extracted.pgreat = 96;
    const over = s.form(); over.delete('payload'); over.set('songId', s.payload.songId);
    expect(await (await s.call('/api/sa/ocr', 'POST', over, { 'X-Browser-Id': BROWSER })).json()).toMatchObject({ ocrStatus: 'mismatch', checks: { withinNotesLimit: false } });
    fetchImpl.mockResolvedValueOnce(new Response('', { status: 429 }));
    const rateLimited = s.form(); rateLimited.delete('payload');
    expect((await s.call('/api/sa/ocr', 'POST', rateLimited, { 'X-Browser-Id': BROWSER })).status).toBe(429);
    s.next();
    expect(await (await s.submit({ ocrStatus: 'rate_limited', isManualEdited: true })).json()).toMatchObject({ submission: { status: 'needs_review' } });
  });

  it('provides bounded CORS preflights and no-store errors for every new route', async () => {
    const s = await setup();
    for (const path of ['/api/sa/ocr', `${s.base}/submissions`, '/api/sa/images/submissions/t/s/f.webp', `${s.base}/admin/submissions`, `${s.base}/admin/submissions/id`, `${s.base}/results`]) {
      const response = await s.call(path, 'OPTIONS');
      expect(response.status).toBe(204);
      expect(response.headers.get('Access-Control-Allow-Headers')).toBe('content-type, x-browser-id, x-admin-token');
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(await response.text()).toBe('');
      await expectError(await s.call(path, 'OPTIONS', undefined, { Origin: 'https://evil.example' }), 403, 'FORBIDDEN');
      await expectError(await s.call(path, 'DELETE'), 405, 'BAD_REQUEST');
    }
    const legacy = await s.call('/api/public-tournaments', 'OPTIONS');
    expect(legacy.status).toBe(204);
    expect(legacy.headers.get('Access-Control-Allow-Headers')).toBe('content-type, x-public-catalog-delete-token');
  });
});
