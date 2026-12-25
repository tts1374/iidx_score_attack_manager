import {
  validateSubmissionBounds, classifyScoreAttackOcrTier,
  verifyOcrNumbers,
  type OcrExtractedData,
  type OcrResult,
  type ScoreAttackApiErrorCode,
} from '@iidx/shared';
import { parseScoreAttackConfig, type PublicCatalogEnv, type ScoreAttackConfig } from '../env.js';

export const OCR_DECISION_MIN_CONFIDENCE = 0.95;

export const OCR_SYSTEM_INSTRUCTION = `You are an OCR extraction engine specialized in beatmania IIDX result screens
(both Arcade smartphone photos and beatmania IIDX INFINITAS screenshots/photos).
Your ONLY job is to read the player's CURRENT PLAY result accurately and return strict JSON.

CRITICAL DISAMBIGUATION RULES:
1. 1P / 2P LAYOUT MIRRORING:
   - On 1P side, the player's result panel is on the LEFT side of the screen (RIVAL / graph on the right).
   - On 2P side, the player's result panel is on the RIGHT side of the screen (RIVAL / graph on the left).
   - Detect which side holds the active player's SCORE / MISS COUNT / JUDGE breakdown panel and read ONLY that panel.
2. CURRENT SCORE vs BEST SCORE (COLOR & LABEL):
   - In the SCORE / MISS COUNT area, there are two columns/rows: "BEST" (previous best, typically orange/gold or labeled BEST) and "CURRENT" (this play, typically cyan/light-blue side or labeled CURRENT / 今回のスコア).
   - ALWAYS extract the CURRENT PLAY value (水色側 / 今回のスコア / 今回のミスカウント). NEVER extract BEST, TARGET, PACEMAKER, or DIFF (+ / -).
3. IGNORE RIVAL LIST & RIVAL TOP:
   - Completely ignore the RIVAL ranking list, RIVAL TOP score, ARENA scores, and NEXT RANK / TARGET DIFF numbers.
4. JUDGE BREAKDOWN:
   - Both first and second rows are printed GREAT, not PGREAT. Row 1 (top GREAT, cyan/rainbow/white flashing) is pgreat; Row 2 (second GREAT, yellow/orange) is great. When all 5 rows are visible, NEVER set pgreat to null and shift the top GREAT into great.
   - Align each number horizontally with its row: Row 1 top GREAT -> pgreat, Row 2 second GREAT -> great, Row 3 GOOD -> good, Row 4 BAD -> bad, Row 5 POOR -> poor. NEVER copy the POOR number into BAD; BAD=0 with POOR=1 or 2 is common.
   - F-COMBO or COMBO BREAK 0 can coexist with POOR > 0 and MISS COUNT > 0 due to empty POOR. NEVER assume missCount=0 or poor=0 from these labels; read the printed numbers. Distinguish digital 8 (middle horizontal bar) from 0 (empty middle).
   - Read exact integers. Do NOT compute or adjust numbers to force a sum; report literally what is printed on screen.
5. PLAY OPTION DETECTION (OPTIONAL):
   - If visible on the result screen, detect the player's chart arrangement option: "正規" (OFF/regular), "MIRROR", "RANDOM", "R-RANDOM", "S-RANDOM", or "FLIP" (DP). If not clearly visible, return "UNKNOWN".
6. UNREADABLE / MISSING VALUES:
   - If a number is obscured by glare, blur, crop, or displays "--" / "-", return null for that field rather than guessing.`;

export const OCR_USER_PROMPT = `Extract the current play's EX SCORE, MISS COUNT, and JUDGE breakdown (PGREAT, GREAT, GOOD, BAD, POOR) from this beatmania IIDX result image.
Follow all disambiguation rules strictly (1P/2P side, cyan/current side only, ignore RIVAL list and BEST).
Map top GREAT to pgreat and second GREAT to great, keeping strict row alignment for BAD vs POOR.
Never assume zero MISS COUNT or POOR from F-COMBO / COMBO BREAK 0; empty POOR can be positive, so read printed digits carefully (8 vs 0).
Return JSON matching the schema.`;

export const OCR_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    exScore: { type: 'INTEGER', nullable: true },
    missCount: { type: 'INTEGER', nullable: true },
    pgreat: { type: 'INTEGER', nullable: true },
    great: { type: 'INTEGER', nullable: true },
    good: { type: 'INTEGER', nullable: true },
    bad: { type: 'INTEGER', nullable: true },
    poor: { type: 'INTEGER', nullable: true },
    detectedSide: { type: 'STRING', enum: ['1P', '2P', 'UNKNOWN'] },
    detectedEnv: { type: 'STRING', enum: ['AC', 'INF', 'UNKNOWN'] },
    playOption: { type: 'STRING', enum: ['正規', 'MIRROR', 'RANDOM', 'R-RANDOM', 'S-RANDOM', 'FLIP', 'UNKNOWN'] },
    confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
  },
  required: ['exScore', 'missCount', 'pgreat', 'great', 'bad', 'poor', 'detectedSide', 'detectedEnv', 'playOption', 'confidence'],
} as const;

export const OCR_TOKEN_TTL_SECONDS = 15 * 60;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
// Multipart boundaries and text fields add overhead beyond the image itself.
const MAX_MULTIPART_BYTES = MAX_IMAGE_BYTES + 64 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface OcrTokenPayload {
  v: 1;
  imageSha256: string;
  exScore: number;
  missCount: number;
  verified: true;
  exp: number;
}

type TokenInput = Pick<OcrTokenPayload, 'imageSha256' | 'exScore' | 'missCount'>;
type TokenFailure = 'INVALID_FORMAT' | 'INVALID_SIGNATURE' | 'INVALID_PAYLOAD' | 'EXPIRED' | 'MISMATCH';
type TokenVerification = { ok: true; payload: OcrTokenPayload } | { ok: false; reason: TokenFailure };

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

function base64Url(bytes: Uint8Array): string {
  return base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid encoding');
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  if (base64Url(bytes) !== value) throw new Error('Noncanonical encoding');
  return bytes;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function tokenPayload(value: unknown): value is OcrTokenPayload {
  return record(value) && Object.keys(value).length === 6
    && value.v === 1 && value.verified === true
    && typeof value.imageSha256 === 'string' && /^[a-f0-9]{64}$/.test(value.imageSha256)
    && nonnegativeInteger(value.exScore) && nonnegativeInteger(value.missCount)
    && nonnegativeInteger(value.exp);
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  if (!secret.trim()) throw new Error('Signing key is unavailable');
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function signOcrToken(
  input: TokenInput,
  secret: string,
  options: { nowMs?: number; ttlSeconds?: number } = {},
): Promise<string> {
  const nowMs = options.nowMs ?? Date.now();
  const ttl = options.ttlSeconds ?? OCR_TOKEN_TTL_SECONDS;
  const payload: OcrTokenPayload = { v: 1, imageSha256: input.imageSha256, exScore: input.exScore,
    missCount: input.missCount, verified: true, exp: Math.floor(nowMs / 1000) + ttl };
  if (!Number.isFinite(nowMs) || !Number.isSafeInteger(ttl) || ttl <= 0 || !tokenPayload(payload)) {
    throw new Error('Invalid token input');
  }
  const encoded = base64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret), new TextEncoder().encode(encoded));
  return `${encoded}.${base64Url(new Uint8Array(signature))}`;
}

export async function verifyOcrToken(
  token: string,
  expected: { imageSha256: string; exScore: number; missCount: number | null },
  secret: string,
  options: { nowMs?: number } = {},
): Promise<TokenVerification> {
  let payloadBytes: Uint8Array;
  let signature: Uint8Array;
  const parts = token.split('.');
  if (parts.length !== 2 || token.length > 4096) return { ok: false, reason: 'INVALID_FORMAT' };
  const encoded = parts[0]!;
  try {
    payloadBytes = decodeBase64Url(encoded);
    signature = decodeBase64Url(parts[1]!);
  } catch {
    return { ok: false, reason: 'INVALID_FORMAT' };
  }
  try {
    if (!await crypto.subtle.verify('HMAC', await hmacKey(secret), new Uint8Array(signature).buffer, new TextEncoder().encode(encoded))) {
      return { ok: false, reason: 'INVALID_SIGNATURE' };
    }
  } catch {
    return { ok: false, reason: 'INVALID_SIGNATURE' };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes));
  } catch {
    return { ok: false, reason: 'INVALID_PAYLOAD' };
  }
  if (!tokenPayload(payload)) return { ok: false, reason: 'INVALID_PAYLOAD' };
  const nowMs = options.nowMs ?? Date.now();
  if (!Number.isFinite(nowMs)) return { ok: false, reason: 'INVALID_PAYLOAD' };
  if (payload.exp <= Math.floor(nowMs / 1000)) return { ok: false, reason: 'EXPIRED' };
  if (payload.imageSha256 !== expected.imageSha256 || payload.exScore !== expected.exScore || payload.missCount !== expected.missCount) {
    return { ok: false, reason: 'MISMATCH' };
  }
  return { ok: true, payload };
}

function extractData(value: unknown): OcrExtractedData {
  if (!record(value) || Object.keys(value).some((key) => !Object.hasOwn(OCR_RESPONSE_SCHEMA.properties, key))) {
    throw new Error('Invalid extraction');
  }
  for (const key of OCR_RESPONSE_SCHEMA.required) {
    if (!Object.hasOwn(value, key)) throw new Error('Missing extraction field');
  }
  for (const [key, schema] of Object.entries(OCR_RESPONSE_SCHEMA.properties)) {
    const field = value[key];
    if (key === 'good' && field === undefined) continue;
    if (schema.type === 'INTEGER') {
      if (field !== null && (typeof field !== 'number' || !Number.isSafeInteger(field))) throw new Error('Invalid integer');
    } else if (typeof field !== 'string' || !(schema.enum as readonly string[]).includes(field)) {
      throw new Error('Invalid enum');
    }
  }
  return {
    exScore: value.exScore as number | null,
    missCount: value.missCount as number | null,
    judge: { pgreat: value.pgreat as number | null, great: value.great as number | null,
      good: (value.good ?? null) as number | null, bad: value.bad as number | null, poor: value.poor as number | null },
    detectedSide: value.detectedSide as OcrExtractedData['detectedSide'],
    detectedEnv: value.detectedEnv as OcrExtractedData['detectedEnv'],
    playOption: value.playOption as NonNullable<OcrExtractedData['playOption']>,
    confidence: value.confidence as OcrExtractedData['confidence'],
  };
}

function providerExtraction(value: unknown): OcrExtractedData {
  if (!record(value) || !Array.isArray(value.candidates) || value.candidates.length !== 1) throw new Error('Invalid candidates');
  const candidate: unknown = value.candidates[0];
  if (!record(candidate) || (candidate.finishReason !== undefined && candidate.finishReason !== 'STOP')
    || !record(candidate.content) || !Array.isArray(candidate.content.parts)) throw new Error('Invalid content');
  let text = '';
  for (const part of candidate.content.parts as unknown[]) {
    if (!record(part)) throw new Error('Invalid part');
    if (part.thought === true) continue;
    if (part.thought !== undefined && part.thought !== false) throw new Error('Invalid thought flag');
    if (typeof part.text !== 'string') throw new Error('Missing text');
    text += part.text;
  }
  return extractData(JSON.parse(text));
}

export interface ScoreAttackOcrOptions {
  allowedOrigin?: string | null;
  fetchImpl?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
  nowMs?: () => number;
  resolveNotesBySongId?: (songId: string) => Promise<number | null>;
}

function ocrResponse(status: number, body: unknown, allowedOrigin?: string | null): Response {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Origin' });
  if (allowedOrigin) {
    headers.set('Access-Control-Allow-Origin', allowedOrigin);
    headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type, X-Browser-Id');
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export function ocrRateLimitedResponse(allowedOrigin?: string | null): Response {
  const body: OcrResult = {
    ocrStatus: 'rate_limited', verified: false, fallbackToManual: true,
    error: { code: 'OCR_RATE_LIMITED', message: 'OCR is temporarily unavailable. Enter the result manually.' },
  };
  return ocrResponse(429, body, allowedOrigin);
}

export async function handleScoreAttackOcrRequest(
  request: Request,
  env: PublicCatalogEnv,
  options: ScoreAttackOcrOptions = {},
): Promise<Response> {
  const respond = (status: number, body: unknown): Response => ocrResponse(status, body, options.allowedOrigin);
  const error = (status: number, code: ScoreAttackApiErrorCode, message: string): Response => respond(status, { error: { code, message } });
  const failure = (rateLimited = false): Response => {
    if (rateLimited) return ocrRateLimitedResponse(options.allowedOrigin);
    const body: OcrResult = {
      ocrStatus: 'failed', verified: false, fallbackToManual: true,
      error: { code: 'OCR_FAILED', message: 'OCR could not read this image. Enter the result manually.' },
    };
    return respond(422, body);
  };
  if (!UUID.test(request.headers.get('X-Browser-Id') ?? '')) return error(400, 'BAD_REQUEST', 'A valid X-Browser-Id is required.');
  if (request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'multipart/form-data') {
    return error(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use multipart/form-data.');
  }
  const contentLength = request.headers.get('Content-Length');
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) return error(400, 'BAD_REQUEST', 'Invalid Content-Length.');
    if (BigInt(contentLength) > BigInt(MAX_MULTIPART_BYTES)) return error(413, 'PAYLOAD_TOO_LARGE', 'The image must not exceed 2 MiB.');
  }
  let form: FormData;
  try {
    // Do not trust Content-Length or buffer an unbounded multipart request.
    const reader = request.body?.getReader();
    if (!reader) return error(400, 'BAD_REQUEST', 'An image form is required.');
    const chunks: ArrayBuffer[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_MULTIPART_BYTES) {
          void reader.cancel().catch(() => undefined);
          return error(413, 'PAYLOAD_TOO_LARGE', 'The image form is too large.');
        }
        chunks.push(new Uint8Array(value).buffer);
      }
    } finally {
      reader.releaseLock();
    }
    form = await new Response(new Blob(chunks), { headers: { 'Content-Type': request.headers.get('Content-Type')! } }).formData();
  } catch {
    return error(400, 'BAD_REQUEST', 'Invalid multipart form.');
  }
  const image = form.get('image');
  if (!(image instanceof Blob) || image.size === 0) return error(400, 'BAD_REQUEST', 'A nonempty image is required.');
  if (image.size > MAX_IMAGE_BYTES) return error(413, 'PAYLOAD_TOO_LARGE', 'The image must not exceed 2 MiB.');
  const rawNotes = form.get('notes');
  let notes: number | null = null;
  if (rawNotes !== null) {
    if (typeof rawNotes !== 'string' || !/^\d+$/.test(rawNotes) || Number(rawNotes) < 1 || Number(rawNotes) > 5000) {
      return error(400, 'VALIDATION_ERROR', 'notes must be an integer between 1 and 5000.');
    }
    notes = Number(rawNotes);
  }
  const songId = form.get('songId');
  if (songId !== null && typeof songId !== 'string') return error(400, 'BAD_REQUEST', 'songId must be a string.');
  try {
    const bytes = new Uint8Array(await image.arrayBuffer());
    if (bytes.length > MAX_IMAGE_BYTES) return error(413, 'PAYLOAD_TOO_LARGE', 'The image must not exceed 2 MiB.');
    const webp = bytes.length >= 12 && new TextDecoder().decode(bytes.subarray(0, 4)) === 'RIFF'
      && new TextDecoder().decode(bytes.subarray(8, 12)) === 'WEBP';
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (!((webp && image.type === 'image/webp') || (jpeg && image.type === 'image/jpeg'))) {
      return error(415, 'UNSUPPORTED_MEDIA_TYPE', 'Only WebP and JPEG images are supported.');
    }
    if (notes === null && typeof songId === 'string' && songId.trim() && options.resolveNotesBySongId) {
      notes = await options.resolveNotesBySongId(songId.trim());
    }
    const config = parseScoreAttackConfig(env);
    try {
      const requestGemini = () => (options.fetchImpl ?? fetch)(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel)}:generateContent`,
        { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiApiKey },
          signal: AbortSignal.timeout(config.ocrTimeoutMs),
          body: JSON.stringify({ systemInstruction: { parts: [{ text: OCR_SYSTEM_INSTRUCTION }] },
            contents: [{ role: 'user', parts: [{ text: OCR_USER_PROMPT }, { inlineData: { mimeType: image.type, data: base64(bytes) } }] }],
            generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: OCR_RESPONSE_SCHEMA } }) },
      );
      let response = await requestGemini();
      if (response.status === 503) {
        await response.body?.cancel();
        const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
        await wait(500);
        response = await requestGemini();
      }
      if (response.status === 429 || response.status === 503) return failure(true);
      if (!response.ok) return failure();
      // Keep body reading inside the timeout error boundary as well as fetch.
      const extracted = providerExtraction(await response.json());
      const verification = verifyOcrNumbers({ exScore: extracted.exScore, missCount: extracted.missCount, ...extracted.judge });
      const withinNotesLimit = nonnegativeInteger(extracted.exScore)
        && validateSubmissionBounds({ exScore: extracted.exScore, missCount: extracted.missCount, notes }).ok;
      const checks = { exScoreFormulaMatch: verification.exScoreFormulaMatch, missCountFormulaMatch: verification.missCountFormulaMatch, withinNotesLimit };
      const verified = classifyScoreAttackOcrTier({ ocrStatus: 'verified', verified: true, extracted, checks }) === 'auto_approved';
      if (verified && extracted.exScore !== null && extracted.missCount !== null) {
        const ocrToken = await signOcrToken({ imageSha256: await sha256Hex(bytes), exScore: extracted.exScore, missCount: extracted.missCount },
          config.ocrSigningSecret, { nowMs: (options.nowMs ?? Date.now)() });
        const body: OcrResult = { ocrStatus: 'verified', verified: true, extracted, checks, ocrToken };
        return respond(200, body);
      }
      const first: OcrResult = { ocrStatus: 'mismatch', verified: false, extracted, checks };
      const body = await adjudicateMismatch(first, { config, bytes, mimeType: image.type, notes, options });
      return respond(200, body);
    } catch (cause) {
      return failure(record(cause) && (cause.name === 'TimeoutError' || cause.name === 'AbortError'));
    }
  } catch {
    return failure();
  }
}

/** Pure candidate generation: change only one printed value on the mismatched side. */
export function buildOcrDecisionCandidates(first: OcrResult, notes: number | null) {
  if (first.ocrStatus !== 'mismatch') return null;
  const e = first.extracted;
  if (e.exScore === null || e.missCount === null || e.confidence === 'low') return null;
  const candidates: Record<string, OcrExtractedData> = {};
  const seen = new Set<string>();
  const add = (key: string, patch: Partial<Pick<OcrExtractedData, 'exScore' | 'missCount'>>, judge: Partial<OcrExtractedData['judge']>, max: number) => {
    const values = [...Object.values(patch), ...Object.values(judge)];
    if (!values.every(v => nonnegativeInteger(v) && v <= max)) return;
    const next = { ...e, ...patch, judge: { ...e.judge, ...judge } };
    if (next.exScore === null || !validateSubmissionBounds({ exScore: next.exScore, missCount: next.missCount, notes }).ok) return;
    const fingerprint = JSON.stringify(next);
    if (fingerprint === JSON.stringify(e) || seen.has(fingerprint)) return;
    seen.add(fingerprint);
    candidates[key] = next;
  };
  let side: 'MISS' | 'EX';
  if (first.checks.exScoreFormulaMatch && first.checks.withinNotesLimit && !first.checks.missCountFormulaMatch
    && e.judge.bad !== null && e.judge.poor !== null) {
    side = 'MISS';
    add('fix_bad', { missCount: e.missCount }, { bad: e.missCount - e.judge.poor, poor: e.judge.poor }, 5000);
    add('fix_poor', { missCount: e.missCount }, { bad: e.judge.bad, poor: e.missCount - e.judge.bad }, 5000);
    add('fix_miss', { missCount: e.judge.bad + e.judge.poor }, { bad: e.judge.bad, poor: e.judge.poor }, 5000);
  } else if (!first.checks.exScoreFormulaMatch && first.checks.missCountFormulaMatch
    && e.judge.pgreat !== null && e.judge.great !== null) {
    side = 'EX';
    add('fix_ex', { exScore: e.judge.pgreat * 2 + e.judge.great }, { pgreat: e.judge.pgreat, great: e.judge.great }, 10000);
    add('fix_great', { exScore: e.exScore }, { pgreat: e.judge.pgreat, great: e.exScore - 2 * e.judge.pgreat }, 10000);
    add('fix_pgreat', { exScore: e.exScore }, { pgreat: (e.exScore - e.judge.great) / 2, great: e.judge.great }, 10000);
  } else return null;
  return Object.keys(candidates).length ? { side, candidates } : null;
}

/** A failed or uncertain adjudication always preserves the complete first reading. */
async function adjudicateMismatch(first: OcrResult, context: {
  config: ScoreAttackConfig; bytes: Uint8Array; mimeType: string; notes: number | null; options: ScoreAttackOcrOptions;
}): Promise<OcrResult> {
  if (first.ocrStatus !== 'mismatch') return first;
  const decision = buildOcrDecisionCandidates(first, context.notes);
  if (!decision) return first;
  try {
    const { config, bytes, mimeType, notes, options } = context;
    const criteria: Record<string, string> = Object.fromEntries(Object.entries(decision.candidates).map(([key, e]) => [key,
      decision.side === 'MISS' ? `MISS COUNT=${e.missCount}, BAD=${e.judge.bad}, POOR=${e.judge.poor}`
        : `EX SCORE=${e.exScore}, PGREAT=${e.judge.pgreat}, GREAT=${e.judge.great}`]));
    criteria.none_or_unclear = 'None of the above combinations matches the active player result panel on the screen, or the digits are obscured/unreadable/dash.';
    const response = await (options.fetchImpl ?? fetch)('https://generativelanguage.googleapis.com/v1beta/decisions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiApiKey },
      signal: AbortSignal.timeout(config.ocrTimeoutMs),
      body: JSON.stringify({ model: config.geminiDecisionModel, input: [
        { type: 'text', text: `The ${decision.side} side alone failed arithmetic checks in the first reading: ${JSON.stringify(first.extracted)}. Compare the candidate combinations with the printed active player result panel. Do not infer digits from arithmetic.` },
        { type: 'image', mime_type: mimeType, data: base64(bytes) },
      ], questions: { adjudicate: { type: 'choice', instructions: 'Choose only the combination actually printed in the active player result panel. If no combination matches or any relevant digit is unclear, choose none_or_unclear.', criteria } } }),
    });
    if (!response.ok) { await response.body?.cancel(); return first; }
    const result: unknown = await response.json();
    const answer = record(result) && record(result.answers) ? result.answers.adjudicate : null;
    if (!record(answer) || typeof answer.choice !== 'string'
      || !Object.hasOwn(decision.candidates, answer.choice)
      || typeof answer.confidence !== 'number' || !Number.isFinite(answer.confidence)
      || answer.confidence < OCR_DECISION_MIN_CONFIDENCE) return first;
    const extracted = decision.candidates[answer.choice]!;
    const arithmetic = verifyOcrNumbers({ exScore: extracted.exScore, missCount: extracted.missCount, ...extracted.judge });
    const withinNotesLimit = extracted.exScore !== null && validateSubmissionBounds({ exScore: extracted.exScore, missCount: extracted.missCount, notes }).ok;
    const checks = { exScoreFormulaMatch: arithmetic.exScoreFormulaMatch, missCountFormulaMatch: arithmetic.missCountFormulaMatch, withinNotesLimit };
    if (classifyScoreAttackOcrTier({ ocrStatus: 'verified', verified: true, extracted, checks }) !== 'auto_approved'
      || extracted.exScore === null || extracted.missCount === null) return first;
    const ocrToken = await signOcrToken({ imageSha256: await sha256Hex(bytes), exScore: extracted.exScore, missCount: extracted.missCount }, config.ocrSigningSecret, { nowMs: (options.nowMs ?? Date.now)() });
    return { ocrStatus: 'verified', verified: true, extracted, checks, ocrToken };
  } catch { return first; }
}
