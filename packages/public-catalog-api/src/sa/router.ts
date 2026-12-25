import {
  sha256Text,
  type ScoreAttackApiErrorResponse,
  type ScoreAttackSettingsUpdateRequest,
  type ScoreAttackSettingsUpdateResponse,
  type ScoreAttackSongInput,
  type ScoreAttackTournamentCreateRequest,
  type ScoreAttackTournamentCreateResponse,
  type ScoreAttackTournamentResponse,
} from '@iidx/shared';
import { createCorsHeaders, createVaryHeaders, resolveCorsContext } from '../cors.js';
import { parsePublicCatalogConfig, type PublicCatalogEnv } from '../env.js';
import { buildRequestFingerprint } from '../rate-limit.js';
import {
  D1ScoreAttackRepository,
  toScoreAttackTournament,
  verifyAdminToken,
  toSubmission,
  type ScoreAttackRepository,
} from './repository.js';
import { handleScoreAttackOcrRequest, ocrRateLimitedResponse } from './ocr.js';
import { ScoreAttackRequestError } from './request.js';
import { getEvidence, reviewInput, submitScore } from './submissions.js';
import { buildResults } from './results.js';

const MAX_BODY_BYTES = 64 * 1024;
const SA_ALLOWED_HEADERS = 'content-type, x-browser-id, x-admin-token';

export interface ScoreAttackDependencies {
  createScoreAttackRepository?: (db: D1Database) => ScoreAttackRepository;
  generateAdminToken?: () => string;
  now?: () => Date;
  randomUUID?: () => string;
  fetchImpl?: typeof fetch;
}

export function generateAdminToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `sa_adm_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

function validationError(message: string): never {
  throw new ScoreAttackRequestError(400, 'VALIDATION_ERROR', message);
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    validationError('body and songs must be objects');
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, max: number, optional = false): string {
  if (value === undefined && optional) return '';
  if (typeof value !== 'string') validationError(`${field} must be a string`);
  const normalized = value.trim();
  const length = Array.from(normalized).length;
  if ((!optional && length === 0) || length > max) validationError(`${field} length is invalid`);
  return normalized;
}

function date(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {
    validationError(`${field} must be a valid YYYY-MM-DD date`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    validationError(`${field} must be a real date`);
  }
  return value;
}

function optionalInteger(value: unknown, field: string, max: number): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) {
    validationError(`${field} must be a positive integer up to ${max}`);
  }
  return value;
}

function songInput(value: unknown): ScoreAttackSongInput {
  const song = object(value);
  const { playStyle, difficulty, level, ruleType } = song;
  if (playStyle !== 'SP' && playStyle !== 'DP') validationError('invalid playStyle');
  if (difficulty !== 'BEGINNER' && difficulty !== 'NORMAL' && difficulty !== 'HYPER'
    && difficulty !== 'ANOTHER' && difficulty !== 'LEGGENDARIA') validationError('invalid difficulty');
  if (typeof level !== 'string' || !/^(?:[1-9]|1[0-2])$/.test(level)) validationError('invalid level');
  if (ruleType !== 'ex_score' && ruleType !== 'miss_count') validationError('invalid ruleType');
  return {
    chartId: optionalInteger(song.chartId, 'chartId', Number.MAX_SAFE_INTEGER),
    title: text(song.title, 'song title', 100), playStyle, difficulty, level, ruleType,
    notes: optionalInteger(song.notes, 'notes', 5000),
  };
}

// The existing shared request requires id; this endpoint also permits server assignment.
function createInput(value: unknown, randomUUID: () => string): ScoreAttackTournamentCreateRequest {
  const input = object(value);
  const id = input.id === undefined ? randomUUID() : input.id;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    validationError('id must be a UUID');
  }
  const hashtag = text(typeof input.hashtag === 'string' ? input.hashtag.trim().replace(/^#/, '') : input.hashtag, 'hashtag', 50);
  if (/\s/.test(hashtag)) validationError('hashtag must not contain whitespace');
  const startDate = date(input.startDate, 'startDate');
  const endDate = date(input.endDate, 'endDate');
  if (startDate > endDate) validationError('startDate must be on or before endDate');
  if (!Array.isArray(input.songs) || input.songs.length < 1 || input.songs.length > 20) {
    validationError('songs must contain 1 to 20 items');
  }
  return {
    id, title: text(input.title, 'title', 50), hashtag,
    organizerName: text(input.organizerName, 'organizerName', 50, true),
    ruleSummary: text(input.ruleSummary, 'ruleSummary', 500, true),
    startDate, endDate, songs: input.songs.map(songInput),
  };
}

function settingsInput(value: unknown): ScoreAttackSettingsUpdateRequest {
  const input = object(value);
  const patch: ScoreAttackSettingsUpdateRequest = {};
  for (const key of ['isResultPublic', 'isAcceptingSubmissions'] as const) {
    if (key in input) {
      if (typeof input[key] !== 'boolean') validationError(`${key} must be boolean`);
      patch[key] = input[key];
    }
  }
  if (Object.keys(patch).length === 0) validationError('at least one setting is required');
  return patch;
}

async function readJson(request: Request): Promise<unknown> {
  if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    throw new ScoreAttackRequestError(415, 'UNSUPPORTED_MEDIA_TYPE', 'content-type must be application/json');
  }
  const length = request.headers.get('content-length');
  if (length !== null && (!Number.isSafeInteger(Number(length)) || Number(length) < 0)) {
    throw new ScoreAttackRequestError(400, 'BAD_REQUEST', 'invalid content-length');
  }
  if (length !== null && Number(length) > MAX_BODY_BYTES) {
    throw new ScoreAttackRequestError(413, 'PAYLOAD_TOO_LARGE', 'request body too large');
  }
  if (!request.body) throw new ScoreAttackRequestError(400, 'BAD_REQUEST', 'request body is required');
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let raw = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new ScoreAttackRequestError(413, 'PAYLOAD_TOO_LARGE', 'request body too large');
      }
      raw += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    if (error instanceof ScoreAttackRequestError) throw error;
    throw new ScoreAttackRequestError(400, 'BAD_REQUEST', 'failed to read request body');
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(raw + decoder.decode());
  } catch {
    throw new ScoreAttackRequestError(400, 'BAD_REQUEST', 'request body must be valid json');
  }
}

export async function handleScoreAttackRequest(
  request: Request, env: PublicCatalogEnv, dependencies: ScoreAttackDependencies = {}, ctx?: ExecutionContext,
): Promise<Response> {
  const path = new URL(request.url).pathname;
  const collection = path === '/api/sa/tournaments';
  const item = /^\/api\/sa\/tournaments\/([^/]+)$/.exec(path);
  const settings = /^\/api\/sa\/tournaments\/([^/]+)\/admin\/settings$/.exec(path);
  const ocr = path === '/api/sa/ocr';
  const image = path.startsWith('/api/sa/images/');
  const submissions = /^\/api\/sa\/tournaments\/([^/]+)\/submissions$/.exec(path);
  const adminList = /^\/api\/sa\/tournaments\/([^/]+)\/admin\/submissions$/.exec(path);
  const review = /^\/api\/sa\/tournaments\/([^/]+)\/admin\/submissions\/([^/]+)$/.exec(path);
  const results = /^\/api\/sa\/tournaments\/([^/]+)\/results$/.exec(path);
  const methods = collection || ocr || submissions ? ['POST', 'OPTIONS']
    : item || image || adminList || results ? ['GET', 'OPTIONS'] : settings || review ? ['PATCH', 'OPTIONS'] : ['OPTIONS'];
  let origin: string | null = null;
  const respond = (status: number, body?: unknown): Response => {
    const headers = origin ? createCorsHeaders(origin, methods, SA_ALLOWED_HEADERS) : createVaryHeaders();
    headers.set('Cache-Control', 'no-store');
    if (status === 405) headers.set('Allow', methods.join(', '));
    if (body !== undefined) headers.set('Content-Type', 'application/json; charset=utf-8');
    return new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
  };
  try {
    const config = parsePublicCatalogConfig(env);
    origin = resolveCorsContext(request.headers.get('Origin'), config.allowedOrigins).allowedOrigin;
    if (!origin) throw new ScoreAttackRequestError(403, 'FORBIDDEN', 'origin not allowed');
    if (!collection && !item && !settings && !ocr && !image && !submissions && !adminList && !review && !results) throw new ScoreAttackRequestError(404, 'NOT_FOUND', 'route not found');
    if (request.method === 'OPTIONS') return respond(204);
    if (!methods.includes(request.method)) throw new ScoreAttackRequestError(405, 'BAD_REQUEST', 'method not allowed');
    if (ocr || submissions || collection) {
      const limiter = ocr ? env.SA_OCR_RATE_LIMIT
        : submissions ? env.SA_SUBMISSIONS_RATE_LIMIT : env.SA_TOURNAMENT_CREATE_RATE_LIMIT;
      if (!limiter) throw new Error('Score attack rate limit binding is required');
      const { success } = await limiter.limit({ key: buildRequestFingerprint(request, config.rateLimitSalt) });
      if (!success) {
        if (ocr) return ocrRateLimitedResponse(origin);
        throw new ScoreAttackRequestError(429, 'RATE_LIMITED', 'rate limit exceeded');
      }
    }
    const repository = dependencies.createScoreAttackRepository?.(env.DB) ?? new D1ScoreAttackRepository(env.DB);
    const randomUUID = dependencies.randomUUID ?? (() => crypto.randomUUID());
    const now = dependencies.now ?? (() => new Date());
    if (ocr) return handleScoreAttackOcrRequest(request, env, {
      allowedOrigin: origin, ...(dependencies.fetchImpl ? { fetchImpl: dependencies.fetchImpl } : {}), nowMs: () => now().getTime(),
      resolveNotesBySongId: (songId) => repository.getSongNotesById(songId),
    });
    if (image) {
      const response = await getEvidence(request, env, repository, path);
      const headers = respond(200).headers;
      headers.set('Content-Type', response.headers.get('Content-Type')!);
      return new Response(response.body, { headers });
    }
    if (collection) {
      const input = createInput(await readJson(request), randomUUID);
      const adminToken = (dependencies.generateAdminToken ?? generateAdminToken)();
      const createdAt = now().toISOString();
      const { songs: inputs, ...fields } = input;
      const record = {
        ...fields, adminTokenHash: await sha256Text(adminToken), createdAt, updatedAt: createdAt,
        isAcceptingSubmissions: true, isResultPublic: false,
      };
      const songs = inputs.map((song, songOrder) => ({ ...song, id: randomUUID(), songOrder }));
      if (!await repository.createTournamentWithSongs(record, songs)) validationError('tournament id already exists');
      const body: ScoreAttackTournamentCreateResponse = {
        tournament: toScoreAttackTournament({ record, songs }), adminToken,
        adminUrl: `/tournaments/${record.id}/admin#token=${adminToken}`,
      };
      return respond(201, body);
    }
    const id = (item ?? settings ?? submissions ?? adminList ?? review ?? results)![1]!;
    const token = request.headers.get('X-Admin-Token');
    if (settings && !token?.trim()) throw new ScoreAttackRequestError(401, 'UNAUTHORIZED', 'admin token is required');
    const stored = await repository.getTournamentById(id);
    if (!stored) throw new ScoreAttackRequestError(404, 'NOT_FOUND', 'tournament not found');
    if (item) {
      const body: ScoreAttackTournamentResponse = { tournament: toScoreAttackTournament(stored) };
      return respond(200, body);
    }
    if (submissions) {
      const result = await submitScore(request, env, repository, stored, now(), randomUUID, ctx);
      return respond(result.status, result.body);
    }
    const validAdmin = Boolean(token?.trim()) && await verifyAdminToken(token!, stored.record.adminTokenHash);
    if (results) {
      if (!stored.record.isResultPublic && !validAdmin) throw new ScoreAttackRequestError(403, 'RESULTS_NOT_PUBLIC', 'Results are not public yet.');
      return respond(200, await buildResults(stored, await repository.listApprovedSubmissionsForResults(id)));
    }
    if (!validAdmin) {
      throw new ScoreAttackRequestError(401, 'UNAUTHORIZED', 'invalid admin token');
    }
    if (adminList) {
      const query = new URL(request.url).searchParams;
      const status = query.get('status');
      if (status !== null && status !== 'approved' && status !== 'needs_review' && status !== 'rejected') validationError('invalid status');
      const listing = await repository.listSubmissionsForAdmin(id, { ...(status ? { status } : {}), ...(query.has('songId') ? { songId: query.get('songId')! } : {}) });
      return respond(200, { counts: listing.counts, items: listing.items.map(toSubmission) });
    }
    if (review) {
      const previous = await repository.getSubmissionById(id, review[2]!);
      if (!previous) throw new ScoreAttackRequestError(404, 'NOT_FOUND', 'submission not found');
      const song = stored.songs.find((s) => s.id === previous.songId);
      if (!song) throw new ScoreAttackRequestError(404, 'NOT_FOUND', 'song not found');
      const patch = reviewInput(await readJson(request), previous, song);
      const updated = await repository.reviewSubmission(id, previous.id, patch, now().toISOString());
      if (!updated) throw new ScoreAttackRequestError(404, 'NOT_FOUND', 'submission not found');
      return respond(200, { submission: toSubmission(updated) });
    }
    const patch = settingsInput(await readJson(request));
    const updated = await repository.updateTournamentSettings(id, patch, now().toISOString());
    if (!updated) throw new ScoreAttackRequestError(404, 'NOT_FOUND', 'tournament not found');
    const body: ScoreAttackSettingsUpdateResponse = { tournament: toScoreAttackTournament(updated) };
    return respond(200, body);
  } catch (error) {
    const failure = error instanceof ScoreAttackRequestError ? error
      : new ScoreAttackRequestError(500, 'INTERNAL_ERROR', 'failed to process score attack request');
    const body: ScoreAttackApiErrorResponse = { error: { code: failure.code, message: failure.message,
      ...(failure.details ? { details: failure.details } : {}) } };
    return respond(failure.status, body);
  }
}
