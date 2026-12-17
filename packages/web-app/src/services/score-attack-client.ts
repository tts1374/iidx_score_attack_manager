import type {
  ErrorParams, RankingResponse, ScoreAttackAdminSubmissionsRequest, ScoreAttackAdminSubmissionsResponse,
  ScoreAttackApiErrorCode, ScoreAttackOcrRequest, ScoreAttackOcrResponse,
  ScoreAttackSettingsUpdateRequest, ScoreAttackSettingsUpdateResponse,
  ScoreAttackSubmissionRequest, ScoreAttackSubmissionResponse,
  ScoreAttackSubmissionReviewRequest, ScoreAttackSubmissionReviewResponse,
  ScoreAttackTournamentCreateRequest, ScoreAttackTournamentCreateResponse, ScoreAttackTournamentResponse,
} from '@iidx/shared';
import type { PublicCatalogRuntimeConfig } from './public-catalog-config';

export class ScoreAttackClientError extends Error {
  constructor(
    public readonly kind: 'api' | 'invalid_response' | 'network' | 'unavailable',
    message: string,
    public readonly code?: ScoreAttackApiErrorCode,
    public readonly status?: number,
    public readonly details?: ErrorParams,
  ) {
    super(message);
    this.name = 'ScoreAttackClientError';
  }
}

type Check = (value: unknown) => boolean;
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const string: Check = (v) => typeof v === 'string';
const number: Check = (v) => typeof v === 'number' && Number.isFinite(v);
const boolean: Check = (v) => typeof v === 'boolean';
const nullable = (check: Check): Check => (v) => v === null || check(v);
const optional = (check: Check): Check => (v) => v === undefined || check(v);
const array = (check: Check): Check => (v) => Array.isArray(v) && v.every(check);
const oneOf = (...values: unknown[]): Check => (v) => values.includes(v);
const shape = (fields: Record<string, Check>): Check => (v) => record(v) && Object.entries(fields).every(([key, check]) => check(v[key]));
const env = nullable(oneOf('AC', 'INF'));
const option = oneOf('正規', 'MIRROR', 'RANDOM', 'R-RANDOM', 'S-RANDOM', 'FLIP', 'UNKNOWN');
const status = oneOf('approved', 'needs_review', 'rejected');
const ocrStatus = oneOf('verified', 'mismatch', 'failed', 'rate_limited', 'manual');
const apiCode = oneOf('BAD_REQUEST', 'VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND',
  'PAYLOAD_TOO_LARGE', 'UNSUPPORTED_MEDIA_TYPE', 'RATE_LIMITED', 'OCR_RATE_LIMITED', 'OCR_FAILED',
  'IMAGE_EXPIRED', 'RESULTS_NOT_PUBLIC', 'INTERNAL_ERROR');
const apiError = shape({ code: apiCode, message: string, details: optional(record) });
const songFields = {
  id: string, title: string, chartId: optional(nullable(number)), playStyle: oneOf('SP', 'DP'),
  difficulty: oneOf('BEGINNER', 'NORMAL', 'HYPER', 'ANOTHER', 'LEGGENDARIA'), level: string,
  ruleType: oneOf('ex_score', 'miss_count'), notes: optional(nullable(number)),
};
const tournamentFields = {
  id: string, title: string, hashtag: string, organizerName: optional(string), ruleSummary: optional(string),
  startDate: string, endDate: string, isResultPublic: boolean,
};
const tournament = shape({ ...tournamentFields, isAcceptingSubmissions: boolean, songs: array(shape({ ...songFields, songOrder: number })) });
const tournamentResponse = shape({ tournament });
const submissionFields = {
  id: string, tournamentId: string, songId: string, djName: string, playEnv: env, playOption: nullable(option),
  exScore: nullable(number), missCount: nullable(number), status, ocrVerified: boolean, imageUrl: nullable(string), updatedAt: string,
};
const submission = shape({
  ...submissionFields, pgreat: nullable(number), great: nullable(number), bad: nullable(number), poor: nullable(number),
  ocrExScore: nullable(number), ocrMissCount: nullable(number), isManualEdited: boolean, ocrStatus,
  reviewNote: nullable(string), reviewedAt: nullable(string), submittedAt: string,
});
const manualOcr = shape({ ocrStatus: oneOf('failed', 'rate_limited'), verified: oneOf(false), fallbackToManual: oneOf(true), error: apiError });
const ocr = (v: unknown) => manualOcr(v) || shape({
  ocrStatus: oneOf('verified', 'mismatch'), verified: boolean, ocrToken: optional(string),
  extracted: shape({ exScore: nullable(number), missCount: nullable(number),
    judge: shape({ pgreat: nullable(number), great: nullable(number), good: optional(nullable(number)), bad: nullable(number), poor: nullable(number) }),
    detectedSide: oneOf('1P', '2P', 'UNKNOWN'), detectedEnv: oneOf('AC', 'INF', 'UNKNOWN'), playOption: optional(option), confidence: oneOf('high', 'medium', 'low') }),
  checks: shape({ exScoreFormulaMatch: boolean, missCountFormulaMatch: boolean, withinNotesLimit: boolean }),
})(v);
const rankings = shape({
  tournament: shape({ ...tournamentFields, participantCount: number, approvedSubmissionCount: number }),
  overallRanking: array(shape({ rank: number, browserIdHash: optional(string), djName: string, playEnv: env,
    playOption: nullable(option), participatedSongs: number, totalExScore: number, totalNotes: nullable(number),
    maxDiff: nullable(number), diffFromAbove: nullable(number),
    songBreakdown: array(shape({ songId: string, exScore: number, missCount: nullable(number), rank: number })) })),
  songRankings: array(shape({ song: shape({ ...songFields, maxScore: nullable(number), aaaThreshold: nullable(number) }),
    entries: array(shape({ rank: number, submissionId: string, djName: string, playEnv: env, playOption: nullable(option),
      exScore: number, missCount: nullable(number), maxDiff: nullable(number), aaaDiff: nullable(number),
      rankGrade: nullable(oneOf('AAA', 'AA', 'A', 'B', 'C', 'D', 'E', 'F')), diffFromAbove: nullable(number),
      ocrVerified: boolean, updatedAt: string })) })),
});

export class FetchScoreAttackClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly config: PublicCatalogRuntimeConfig, fetchImpl?: typeof fetch) {
    this.fetchImpl = fetchImpl ?? fetch.bind(globalThis);
  }

  isAvailable(): boolean { return Boolean(this.config.apiBaseUrl); }

  private endpoint(path: string): URL {
    if (!this.config.apiBaseUrl) throw new ScoreAttackClientError('unavailable', 'Score Attack API is unavailable.');
    const base = this.config.apiBaseUrl;
    return new URL(`api/sa/${path}`, base.endsWith('/') ? base : `${base}/`);
  }

  private async fetchResponse(url: URL, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, redirect: 'error' });
    } catch {
      throw new ScoreAttackClientError('network', 'Score Attack request failed.');
    }
  }

  private failure(body: unknown, status: number): ScoreAttackClientError {
    if (record(body) && apiError(body.error) && record(body.error)) {
      return new ScoreAttackClientError('api', body.error.message as string,
        body.error.code as ScoreAttackApiErrorCode, status, body.error.details as ErrorParams | undefined);
    }
    return new ScoreAttackClientError('api', 'Score Attack request failed.', undefined, status);
  }

  private async json<T>(url: URL, init: RequestInit, check: Check, allowManual = false): Promise<T> {
    const response = await this.fetchResponse(url, init);
    let body: unknown;
    try { body = await response.json(); } catch {
      throw new ScoreAttackClientError('invalid_response', 'Invalid Score Attack JSON response.', undefined, response.status);
    }
    if (!response.ok && !(allowManual && [422, 429].includes(response.status) && manualOcr(body))) {
      throw this.failure(body, response.status);
    }
    if (!check(body)) throw new ScoreAttackClientError('invalid_response', 'Invalid Score Attack response.', undefined, response.status);
    return body as T;
  }

  async createTournament(request: ScoreAttackTournamentCreateRequest): Promise<ScoreAttackTournamentCreateResponse> {
    return this.json(this.endpoint('tournaments'), this.jsonBody('POST', request),
      shape({ tournament, adminToken: string, adminUrl: string }));
  }

  async getTournament(tournamentId: string): Promise<ScoreAttackTournamentResponse> {
    return this.json(this.endpoint(`tournaments/${encodeURIComponent(tournamentId)}`), { cache: 'no-store' }, tournamentResponse);
  }

  async requestOcr(browserId: string, request: ScoreAttackOcrRequest): Promise<ScoreAttackOcrResponse> {
    const body = this.imageForm(request.image);
    if (request.songId !== undefined) body.set('songId', request.songId);
    if (request.notes !== undefined) body.set('notes', String(request.notes));
    return this.json(this.endpoint('ocr'), { method: 'POST', headers: { 'X-Browser-Id': browserId }, body }, ocr, true);
  }

  async submitScore(tournamentId: string, browserId: string, request: ScoreAttackSubmissionRequest): Promise<ScoreAttackSubmissionResponse> {
    const body = this.imageForm(request.image);
    body.set('payload', JSON.stringify(request.payload));
    return this.json(this.endpoint(`tournaments/${encodeURIComponent(tournamentId)}/submissions`),
      { method: 'POST', headers: { 'X-Browser-Id': browserId }, body },
      shape({ submission: shape({ ...submissionFields, isUpdated: boolean }), sharePayload: shape({ hashtag: string, songTitle: string, scoreText: string, resultUrl: string }) }));
  }

  async getResults(tournamentId: string, options: { adminToken?: string } = {}): Promise<RankingResponse> {
    return this.json(this.endpoint(`tournaments/${encodeURIComponent(tournamentId)}/results`),
      { cache: 'no-store', headers: options.adminToken ? { 'X-Admin-Token': options.adminToken } : {} }, rankings);
  }

  async listAdminSubmissions(tournamentId: string, adminToken: string, filters: ScoreAttackAdminSubmissionsRequest = {}): Promise<ScoreAttackAdminSubmissionsResponse> {
    const url = this.endpoint(`tournaments/${encodeURIComponent(tournamentId)}/admin/submissions`);
    if (filters.status !== undefined) url.searchParams.set('status', filters.status);
    if (filters.songId !== undefined) url.searchParams.set('songId', filters.songId);
    return this.json(url, { cache: 'no-store', headers: this.adminHeaders(adminToken) },
      shape({ counts: shape({ total: number, approved: number, needsReview: number, rejected: number }), items: array(submission) }));
  }

  async reviewSubmission(tournamentId: string, submissionId: string, adminToken: string, request: ScoreAttackSubmissionReviewRequest): Promise<ScoreAttackSubmissionReviewResponse> {
    return this.json(this.endpoint(`tournaments/${encodeURIComponent(tournamentId)}/admin/submissions/${encodeURIComponent(submissionId)}`),
      this.jsonBody('PATCH', request, adminToken), shape({ submission }));
  }

  async updateAdminSettings(tournamentId: string, adminToken: string, request: ScoreAttackSettingsUpdateRequest): Promise<ScoreAttackSettingsUpdateResponse> {
    return this.json(this.endpoint(`tournaments/${encodeURIComponent(tournamentId)}/admin/settings`),
      this.jsonBody('PATCH', request, adminToken), tournamentResponse);
  }

  async fetchEvidenceImage(imageUrl: string, adminToken: string): Promise<Blob> {
    const headers = this.adminHeaders(adminToken);
    const endpoint = this.endpoint('images/');
    let url: URL;
    try { url = new URL(imageUrl, endpoint); } catch {
      throw new ScoreAttackClientError('invalid_response', 'Invalid evidence URL.');
    }
    if (url.origin !== endpoint.origin || !['http:', 'https:'].includes(url.protocol) ||
        url.username || url.password || !url.pathname.startsWith(endpoint.pathname) || url.pathname === endpoint.pathname) {
      throw new ScoreAttackClientError('invalid_response', 'Invalid evidence URL.');
    }
    const response = await this.fetchResponse(url, { cache: 'no-store', headers });
    if (!response.ok) {
      let body: unknown;
      try { body = await response.json(); } catch { body = null; }
      throw this.failure(body, response.status);
    }
    try { return await response.blob(); } catch {
      throw new ScoreAttackClientError('network', 'Evidence image could not be read.');
    }
  }

  private adminHeaders(token: string): Record<string, string> {
    if (!token.trim()) throw new ScoreAttackClientError('api', 'Admin token is required.', 'UNAUTHORIZED');
    return { 'X-Admin-Token': token };
  }

  private jsonBody(method: string, request: unknown, token?: string): RequestInit {
    return { method, headers: { 'Content-Type': 'application/json', ...(token !== undefined ? this.adminHeaders(token) : {}) }, body: JSON.stringify(request) };
  }

  private imageForm(image: Blob): FormData {
    const form = new FormData();
    form.set('image', image, image.type === 'image/webp' ? 'image.webp' : 'image.jpg');
    return form;
  }
}

export type ScoreAttackClient = Pick<FetchScoreAttackClient,
  'isAvailable' | 'createTournament' | 'getTournament' | 'requestOcr' | 'submitScore' | 'getResults' |
  'listAdminSubmissions' | 'reviewSubmission' | 'updateAdminSettings' | 'fetchEvidenceImage'>;
