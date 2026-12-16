import { describe, expect, it, vi } from 'vitest';
import type { OcrExtractedData } from '@iidx/shared';
import type { PublicCatalogEnv } from '../src/env.js';
import {
  handleScoreAttackOcrRequest,
  buildOcrDecisionCandidates,
  OCR_DECISION_MIN_CONFIDENCE,
  OCR_RESPONSE_SCHEMA,
  OCR_SYSTEM_INSTRUCTION,
  OCR_TOKEN_TTL_SECONDS,
  OCR_USER_PROMPT,
  sha256Hex,
  signOcrToken,
  verifyOcrToken,
  type ScoreAttackOcrOptions,
} from '../src/sa/ocr.js';

const NOW = 1_800_000_000_000;
const BROWSER_ID = 'b47b3340-15ed-4ab7-a58f-67c6dd7079b4';
const WEBP = new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
const EXTRACTION = {
  exScore: 190, missCount: 5, pgreat: 90, great: 10, good: 1, bad: 2, poor: 3,
  detectedSide: '2P', detectedEnv: 'INF', playOption: 'MIRROR', confidence: 'high',
};

function environment(): PublicCatalogEnv {
  return {
    DB: {} as D1Database,
    ALLOWED_ORIGINS: 'https://example.com',
    RATE_LIMIT_SALT: 'test-salt',
    EVIDENCE_BUCKET: {} as R2Bucket,
    GEMINI_API_KEY: 'private-test-gemini-key',
    OCR_SIGNING_SECRET: 'private-test-signing-secret',
  };
}

function multipart(options: {
  bytes?: Uint8Array; mime?: string; notes?: string; songId?: string; browserId?: string | null;
  contentLength?: string; omitImage?: boolean; imageText?: string;
} = {}): Request {
  const form = new FormData();
  if (!options.omitImage) {
    if (options.imageText !== undefined) form.set('image', options.imageText);
    else form.set('image', new Blob([new Uint8Array(options.bytes ?? WEBP).buffer], { type: options.mime ?? 'image/webp' }), 'result');
  }
  if (options.notes !== undefined) form.set('notes', options.notes);
  if (options.songId !== undefined) form.set('songId', options.songId);
  const headers = new Headers();
  if (options.browserId !== null) headers.set('X-Browser-Id', options.browserId ?? BROWSER_ID);
  if (options.contentLength !== undefined) headers.set('Content-Length', options.contentLength);
  return new Request('https://api.example.com/api/sa/ocr', { method: 'POST', headers, body: form });
}

function gemini(data: unknown = EXTRACTION): Response {
  const json = JSON.stringify(data);
  return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [
    { thought: true, text: 'Ignore this non-JSON thought.' },
    { text: json.slice(0, 20) }, { text: json.slice(20) },
  ] } }] });
}

function provider(data: unknown = EXTRACTION) {
  return vi.fn<typeof fetch>(async () => gemini(data));
}

function run(request = multipart(), fetchImpl: typeof fetch = provider(), options: ScoreAttackOcrOptions = {}, env = environment()) {
  return handleScoreAttackOcrRequest(request, env, { fetchImpl, nowMs: () => NOW, ...options });
}

async function body(response: Response): Promise<Record<string, unknown>> {
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
  expect(response.headers.get('Vary')).toBe('Origin');
  const text = await response.text();
  expect(text).not.toContain(environment().GEMINI_API_KEY);
  expect(text).not.toContain(environment().OCR_SIGNING_SECRET);
  return JSON.parse(text) as Record<string, unknown>;
}

describe('score attack OCR handler', () => {
  const missMismatch = { ...EXTRACTION, missCount: 2, bad: 2, poor: 2 };
  const decision = (choice = 'fix_bad', confidence: unknown = 0.995) => Response.json({ answers: { adjudicate: { choice, confidence } } });

  it('adjudicates the MISS side once and signs the corrected reading', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(gemini(missMismatch)).mockResolvedValueOnce(decision());
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      const result = await body(await run(multipart(), fetchImpl));
      expect(result).toMatchObject({ ocrStatus: 'verified', verified: true, extracted: { exScore: 190, missCount: 2, judge: { bad: 0, poor: 2 } } });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      const [url, init] = fetchImpl.mock.calls[1]!;
      expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/decisions');
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('x-goog-api-key')).toBe(environment().GEMINI_API_KEY);
      expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(timeout.mock.calls).toEqual([[12000], [12000]]);
      const sent = JSON.parse(String(init?.body));
      expect(sent.model).toBe('gemini-decision-2');
      expect(sent.input).toContainEqual({ type: 'image', mime_type: 'image/webp', data: btoa(String.fromCharCode(...WEBP)) });
      expect(sent.input[0].text).toContain('MISS');
      expect(sent.questions.adjudicate.type).toBe('choice');
      expect(Object.keys(sent.questions.adjudicate.criteria)).toEqual(['fix_bad', 'fix_poor', 'fix_miss', 'none_or_unclear']);
      expect(await verifyOcrToken(result.ocrToken as string, { imageSha256: await sha256Hex(WEBP), exScore: 190, missCount: 2 }, environment().OCR_SIGNING_SECRET!, { nowMs: NOW })).toMatchObject({ ok: true });
    } finally { timeout.mockRestore(); }
  });

  it('corrects EX and binds the new score to the token using the configured decision model', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(gemini({ ...EXTRACTION, exScore: 1594, pgreat: 782, great: 49 })).mockResolvedValueOnce(decision('fix_ex', 0.993));
    const result = await body(await run(multipart({ notes: '1000' }), fetchImpl, {}, { ...environment(), GEMINI_DECISION_MODEL: 'custom-decision' }));
    expect(result).toMatchObject({ ocrStatus: 'verified', extracted: { exScore: 1613, judge: { pgreat: 782, great: 49 } } });
    expect(JSON.parse(String(fetchImpl.mock.calls[1]![1]?.body)).model).toBe('custom-decision');
    expect(await verifyOcrToken(result.ocrToken as string, { imageSha256: await sha256Hex(WEBP), exScore: 1613, missCount: 5 }, environment().OCR_SIGNING_SECRET!, { nowMs: NOW })).toMatchObject({ ok: true });
    expect(await verifyOcrToken(result.ocrToken as string, { imageSha256: await sha256Hex(WEBP), exScore: 1594, missCount: 5 }, environment().OCR_SIGNING_SECRET!, { nowMs: NOW })).toMatchObject({ ok: false });
  });

  it.each([
    ['fix_bad', 0.949], ['none_or_unclear', 0.996], ['unknown', 1], ['toString', 1], ['fix_bad', '0.995'], ['fix_bad', null],
  ])('preserves first mismatch for choice %s / confidence %s', async (choice, confidence) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(gemini(missMismatch)).mockResolvedValueOnce(decision(choice as string, confidence));
    const result = await body(await run(multipart(), fetchImpl));
    expect(result).toMatchObject({ ocrStatus: 'mismatch', verified: false, extracted: { missCount: 2, judge: { bad: 2, poor: 2 } } });
    expect(result.ocrToken).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('accepts the exact confidence threshold', async () => {
    expect(OCR_DECISION_MIN_CONFIDENCE).toBe(0.95);
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(gemini(missMismatch)).mockResolvedValueOnce(decision('fix_bad', OCR_DECISION_MIN_CONFIDENCE));
    expect((await body(await run(multipart(), fetchImpl))).ocrStatus).toBe('verified');
  });

  it.each([NaN, Infinity, -Infinity])('rejects nonfinite confidence %s', async confidence => {
    const response = Response.json({});
    vi.spyOn(response, 'json').mockResolvedValue({ answers: { adjudicate: { choice: 'fix_bad', confidence } } });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(gemini(missMismatch)).mockResolvedValueOnce(response);
    expect((await body(await run(multipart(), fetchImpl))).ocrStatus).toBe('mismatch');
  });

  it.each(['503', '429', 'timeout', 'network', 'invalid-json', 'missing-answer'] as const)('keeps the complete first mismatch after decision failure: %s', async mode => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(gemini(missMismatch));
    const response = mode === 'invalid-json' ? new Response('{') : mode === 'missing-answer' ? Response.json({}) : new Response('unavailable', { status: Number(mode) || 503 });
    const cancel = vi.spyOn(response.body!, 'cancel');
    if (mode === 'timeout' || mode === 'network') fetchImpl.mockRejectedValueOnce(mode === 'timeout' ? new DOMException('timeout', 'TimeoutError') : new Error('offline'));
    else fetchImpl.mockResolvedValueOnce(response);
    const result = await body(await run(multipart(), fetchImpl));
    expect(result).toMatchObject({ ocrStatus: 'mismatch', verified: false, extracted: { exScore: 190, missCount: 2, judge: { bad: 2, poor: 2 } } });
    expect(result.ocrToken).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    if (mode === '503' || mode === '429') expect(cancel).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...missMismatch, exScore: 189 }, { ...missMismatch, missCount: null }, { ...missMismatch, exScore: null },
    { ...missMismatch, confidence: 'low' }, { ...missMismatch, bad: null }, { ...missMismatch, poor: null },
    { ...EXTRACTION, exScore: 189, pgreat: null }, { ...EXTRACTION, exScore: 189, great: null },
    { ...EXTRACTION, confidence: 'low' },
    { ...EXTRACTION, missCount: 2, bad: 3000, poor: 3000 },
  ])('skips decision for both-side mismatch, missing fields, or low confidence: %j', async extraction => {
    const fetchImpl = provider(extraction);
    expect((await body(await run(multipart(), fetchImpl))).ocrStatus).toBe('mismatch');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('filters negative, fractional, unchanged, and notes-exceeding candidates without mutating the first reading', async () => {
    const result = await body(await run(multipart(), provider({ ...EXTRACTION, exScore: 1594, pgreat: 900, great: 49 })));
    const original = JSON.stringify(result);
    const set = buildOcrDecisionCandidates(result as unknown as import('@iidx/shared').OcrResult, 1000)!;
    expect(Object.keys(set.candidates)).toEqual(['fix_ex']); // GREAT would be negative; PGREAT would be fractional.
    expect(buildOcrDecisionCandidates(result as unknown as import('@iidx/shared').OcrResult, 500)).toBeNull();
    expect(JSON.stringify(result)).toBe(original);
    const hugeMiss = await body(await run(multipart(), provider({ ...EXTRACTION, missCount: 2, bad: 3000, poor: 3000 })));
    expect(buildOcrDecisionCandidates(hugeMiss as unknown as import('@iidx/shared').OcrResult, null)).toBeNull();
  });
  it.each([
    { name: 'WebP without notes', bytes: WEBP, mime: 'image/webp' },
    { name: 'JPEG with notes', bytes: JPEG, mime: 'image/jpeg', notes: '100' },
  ])('verifies $name and issues a token bound to image bytes and extracted numbers', async ({ name: _name, ...input }) => {
    const fetchImpl = provider();
    const response = await run(multipart(input), fetchImpl, { allowedOrigin: 'https://example.com' });
    expect(response.status).toBe(200);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://example.com');
    expect(response.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type, X-Browser-Id');
    expect(response.headers.get('Access-Control-Allow-Methods')).toBe('POST, OPTIONS');
    const result = await body(response);
    expect(result).toMatchObject({ ocrStatus: 'verified', verified: true,
      extracted: { exScore: 190, missCount: 5, judge: { pgreat: 90, great: 10, good: 1, bad: 2, poor: 3 },
        detectedSide: '2P', detectedEnv: 'INF', playOption: 'MIRROR', confidence: 'high' },
      checks: { exScoreFormulaMatch: true, missCountFormulaMatch: true, withinNotesLimit: true } });
    expect(await verifyOcrToken(result.ocrToken as string, {
      imageSha256: await sha256Hex(input.bytes), exScore: 190, missCount: 5,
    }, environment().OCR_SIGNING_SECRET!, { nowMs: NOW })).toMatchObject({ ok: true,
      payload: { v: 1, verified: true, exp: NOW / 1000 + 900 } });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
    expect(String(url)).not.toContain(environment().GEMINI_API_KEY);
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBe(environment().GEMINI_API_KEY);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const sent = JSON.parse(init?.body as string);
    expect(sent).toEqual({ systemInstruction: { parts: [{ text: OCR_SYSTEM_INSTRUCTION }] },
      contents: [{ role: 'user', parts: [{ text: OCR_USER_PROMPT }, { inlineData: { mimeType: input.mime, data: btoa(String.fromCharCode(...input.bytes)) } }] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: OCR_RESPONSE_SCHEMA } });
    expect(sent.systemInstruction.parts[0].text).toContain('Row 1 (top GREAT, cyan/rainbow/white flashing) is pgreat');
    expect(sent.systemInstruction.parts[0].text).toContain('Row 4 BAD -> bad, Row 5 POOR -> poor. NEVER copy the POOR number into BAD');
    expect(sent.systemInstruction.parts[0].text).toContain('F-COMBO or COMBO BREAK 0 can coexist with POOR > 0 and MISS COUNT > 0 due to empty POOR');
    expect(sent.systemInstruction.parts[0].text).toContain('Distinguish digital 8 (middle horizontal bar) from 0 (empty middle)');
    expect(sent.contents[0].parts[0].text).toContain('Map top GREAT to pgreat and second GREAT to great, keeping strict row alignment for BAD vs POOR.');
    expect(sent.contents[0].parts[0].text).toContain('F-COMBO / COMBO BREAK 0; empty POOR can be positive, so read printed digits carefully (8 vs 0).');
    expect(JSON.stringify(sent)).not.toContain(environment().OCR_SIGNING_SECRET);
  });

  it.each([
    { model: 'model/name', timeoutMs: '25', expectedModel: 'model%2Fname', expectedTimeout: 25 },
    { model: undefined, timeoutMs: undefined, expectedModel: 'gemini-3.5-flash-lite', expectedTimeout: 12000 },
  ])('uses model $expectedModel and timeout $expectedTimeout', async ({ model, timeoutMs, expectedModel, expectedTimeout }) => {
    const env = environment();
    if (model !== undefined) env.GEMINI_MODEL = model;
    if (timeoutMs !== undefined) env.OCR_TIMEOUT_MS = timeoutMs;
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      const fetchImpl = provider();
      expect((await run(multipart(), fetchImpl, {}, env)).status).toBe(200);
      expect(fetchImpl.mock.calls[0]![0]).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${expectedModel}:generateContent`);
      expect(timeout.mock.calls).toEqual([[expectedTimeout]]);
    } finally {
      timeout.mockRestore();
    }
  });

  it('normalizes omitted optional good to null', async () => {
    const { good: _good, ...data } = EXTRACTION;
    const result = await body(await run(multipart(), provider(data)));
    expect((result.extracted as OcrExtractedData).judge.good).toBeNull();
    expect(result.verified).toBe(true);
  });

  it('resolves notes from a trimmed songId only when notes are absent', async () => {
    const resolveNotesBySongId = vi.fn(async () => 90);
    const result = await body(await run(multipart({ songId: ' song-1 ' }), provider(), { resolveNotesBySongId }));
    expect(resolveNotesBySongId).toHaveBeenCalledTimes(1);
    expect(resolveNotesBySongId).toHaveBeenCalledWith('song-1');
    expect(result).toMatchObject({ ocrStatus: 'mismatch', checks: { withinNotesLimit: false } });
    resolveNotesBySongId.mockClear();
    const explicit = await body(await run(multipart({ songId: 'song-1', notes: '100' }), provider(), { resolveNotesBySongId }));
    expect(explicit.verified).toBe(true);
    expect(resolveNotesBySongId).not.toHaveBeenCalled();
  });

  it('allows unavailable notes and enforces absolute bounds without a song lookup', async () => {
    const resolveNotesBySongId = vi.fn(async () => null);
    expect((await body(await run(multipart({ songId: 'song-1' }), provider(), { resolveNotesBySongId }))).verified).toBe(true);
    const result = await body(await run(multipart(), provider({ ...EXTRACTION, exScore: 10002, pgreat: 4996 })));
    expect(result).toMatchObject({ ocrStatus: 'mismatch', checks: { exScoreFormulaMatch: true, withinNotesLimit: false } });
    expect(result).not.toHaveProperty('ocrToken');
  });

  it.each([
    { exScore: 191 }, { missCount: 6 }, { exScore: null }, { pgreat: null }, { missCount: null },
    { exScore: -1 }, { bad: -1, missCount: 2 },
  ])('withholds a token for mismatched/unreadable numbers %j', async (override) => {
    const response = await run(multipart(), provider({ ...EXTRACTION, ...override }));
    expect(response.status).toBe(200);
    const result = await body(response);
    expect(result).toMatchObject({ ocrStatus: 'mismatch', verified: false });
    expect(result).not.toHaveProperty('ocrToken');
  });

  it.each([
    { notes: '94' },
    { notes: '1', data: { ...EXTRACTION, exScore: 2, pgreat: 1, great: 0, missCount: 2, bad: 1, poor: 1 } },
  ])('rejects formula-matching results above score or miss limits for $notes notes', async ({ notes, data }) => {
    const response = await run(multipart({ notes }), provider(data ?? EXTRACTION));
    expect(response.status).toBe(200);
    const result = await body(response);
    expect(result).toMatchObject({ ocrStatus: 'mismatch', verified: false,
      checks: { exScoreFormulaMatch: true, missCountFormulaMatch: true, withinNotesLimit: false } });
    expect(result).not.toHaveProperty('ocrToken');
  });

  it.each(['1', '5000'])('accepts valid notes boundary %s', async (notes) => {
    const data = { ...EXTRACTION, exScore: 2, pgreat: 1, great: 0, missCount: 1, bad: 0, poor: 1 };
    expect((await body(await run(multipart({ notes }), provider(data)))).verified).toBe(true);
  });

  it('accepts an image exactly 2 MiB with legitimate multipart overhead', async () => {
    const bytes = new Uint8Array(2 * 1024 * 1024);
    bytes.set(WEBP);
    const response = await run(multipart({ bytes, contentLength: String(bytes.length + 500) }));
    expect(response.status).toBe(200);
  });

  it.each([null, '1'])('bounds actual request reads with Content-Length %j', async (contentLength) => {
    const headers = new Headers({ 'X-Browser-Id': BROWSER_ID, 'Content-Type': 'multipart/form-data; boundary=test' });
    if (contentLength !== null) headers.set('Content-Length', contentLength);
    const fetchImpl = provider();
    const request = new Request('https://api.example.com', { method: 'POST', headers,
      body: new Blob([new Uint8Array(2 * 1024 * 1024 + 64 * 1024 + 1)]) });
    const response = await run(request, fetchImpl);
    expect(response.status).toBe(413);
    expect(await body(response)).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE' } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('retries HTTP 503 once after backoff with a fresh timeout and issues a valid token on success', async () => {
    const unavailable = new Response('provider-private-body', { status: 503 });
    const cancel = vi.spyOn(unavailable.body!, 'cancel');
    const fetchImpl = provider().mockResolvedValueOnce(unavailable);
    const wait = vi.fn(async (_ms: number) => {
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledTimes(1);
    });
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      const response = await run(multipart(), fetchImpl, { wait });
      expect(response.status).toBe(200);
      const result = await body(response);
      expect(result).toMatchObject({ ocrStatus: 'verified', verified: true });
      expect(await verifyOcrToken(result.ocrToken as string, {
        imageSha256: await sha256Hex(WEBP), exScore: 190, missCount: 5,
      }, environment().OCR_SIGNING_SECRET!, { nowMs: NOW })).toMatchObject({ ok: true });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(wait.mock.calls).toEqual([[500]]);
      expect(timeout.mock.calls).toEqual([[12000], [12000]]);
      const [firstUrl, firstInit] = fetchImpl.mock.calls[0]!;
      const [secondUrl, secondInit] = fetchImpl.mock.calls[1]!;
      expect(secondUrl).toBe(firstUrl);
      expect(secondInit?.body).toBe(firstInit?.body);
      expect(firstInit?.signal).toBeInstanceOf(AbortSignal);
      expect(secondInit?.signal).toBeInstanceOf(AbortSignal);
      expect(secondInit?.signal).not.toBe(firstInit?.signal);
    } finally {
      timeout.mockRestore();
    }
  });

  it.each([
    { status: 429, attempts: 1, waits: 0 },
    { status: 503, attempts: 2, waits: 1 },
  ])('returns manual fallback after $attempts attempt(s) for provider HTTP $status', async ({ status, attempts, waits }) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('provider-private-body', { status }));
    const wait = vi.fn(async (_ms: number) => {});
    const response = await run(multipart(), fetchImpl, { allowedOrigin: 'https://example.com', wait });
    expect(response.status).toBe(429);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://example.com');
    const result = await body(response);
    expect(result).toEqual({ ocrStatus: 'rate_limited', verified: false, fallbackToManual: true,
      error: { code: 'OCR_RATE_LIMITED', message: expect.any(String) } });
    expect(JSON.stringify(result)).not.toContain('provider-private-body');
    expect(fetchImpl).toHaveBeenCalledTimes(attempts);
    expect(wait).toHaveBeenCalledTimes(waits);
    if (waits) expect(wait).toHaveBeenCalledWith(500);
  });

  it.each(['TimeoutError', 'AbortError'])('maps %s to rate limited with no retry', async (name) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => { throw new DOMException(environment().GEMINI_API_KEY, name); });
    const response = await run(multipart(), fetchImpl);
    expect(response.status).toBe(429);
    expect(await body(response)).toMatchObject({ ocrStatus: 'rate_limited', fallbackToManual: true, error: { code: 'OCR_RATE_LIMITED' } });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('aborts an in-flight mock fetch at the configured timeout without retry', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => new Promise<Response>((_resolve, reject) => {
      const signal = init!.signal!;
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const response = await run(multipart(), fetchImpl, {}, { ...environment(), OCR_TIMEOUT_MS: '1' });
    expect(response.status).toBe(429);
    expect(await body(response)).toMatchObject({ ocrStatus: 'rate_limited', fallbackToManual: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each<Record<string, unknown>>([
    { detectedSide: '3P' }, { detectedEnv: 'PS2' }, { playOption: 'OFF' }, { confidence: 'certain' },
    { exScore: '190' }, { missCount: 5.1 }, { pgreat: true }, { good: '1' }, { good: 1.5 }, { bad: [] },
    { poor: {} }, { unknown: 1 }, { toString: 'extra' },
  ])('fails closed on schema violations %j', async (override) => {
    const response = await run(multipart(), provider({ ...EXTRACTION, ...override }));
    expect(response.status).toBe(422);
    expect(await body(response)).toMatchObject({ ocrStatus: 'failed', verified: false, fallbackToManual: true, error: { code: 'OCR_FAILED' } });
  });

  it.each(OCR_RESPONSE_SCHEMA.required)('rejects missing required field %s', async (field) => {
    const data: Record<string, unknown> = { ...EXTRACTION };
    delete data[field];
    const response = await run(multipart(), provider(data));
    expect(response.status).toBe(422);
    expect(await body(response)).toMatchObject({ ocrStatus: 'failed', error: { code: 'OCR_FAILED' } });
  });

  it.each([
    ['HTTP 400', () => new Response('provider-private-body', { status: 400 })],
    ['HTTP 500', () => new Response(`${environment().GEMINI_API_KEY} ${environment().OCR_SIGNING_SECRET} provider-private-body`, { status: 500 })],
    ['invalid provider JSON', () => new Response('provider-private-body')],
    ['invalid extracted JSON', () => Response.json({ candidates: [{ content: { parts: [{ text: 'provider-private-body' }] } }] })],
    ['network error', () => { throw new Error(`${environment().GEMINI_API_KEY} ${environment().OCR_SIGNING_SECRET} provider-private-body`); }],
    ['no candidates', () => Response.json({ candidates: [] })],
    ['missing content', () => Response.json({ candidates: [{}] })],
    ['truncated output', () => Response.json({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: JSON.stringify(EXTRACTION) }] } }] })],
    ['thought only', () => Response.json({ candidates: [{ content: { parts: [{ thought: true, text: JSON.stringify(EXTRACTION) }] } }] })],
    ['null extraction', () => gemini(null)],
  ] as const)('returns sanitized failure for %s', async (_name, makeResponse) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => makeResponse());
    const response = await run(multipart(), fetchImpl);
    expect(response.status).toBe(422);
    const result = await body(response);
    expect(result).toMatchObject({ ocrStatus: 'failed', verified: false, fallbackToManual: true, error: { code: 'OCR_FAILED' } });
    expect(JSON.stringify(result)).not.toContain('provider-private-body');
    expect(result).not.toHaveProperty('ocrToken');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('treats a timeout during response body reading as rate limited', async () => {
    const fetchImpl = provider();
    const response = gemini();
    vi.spyOn(response, 'json').mockRejectedValue(new DOMException('private provider data', 'TimeoutError'));
    fetchImpl.mockResolvedValue(response);
    const result = await run(multipart(), fetchImpl);
    expect(result.status).toBe(429);
    expect(await body(result)).toMatchObject({ ocrStatus: 'rate_limited' });
  });

  it.each([
    { input: { browserId: null }, status: 400, code: 'BAD_REQUEST' },
    { input: { browserId: 'invalid' }, status: 400, code: 'BAD_REQUEST' },
    { input: { browserId: `${BROWSER_ID}extra` }, status: 400, code: 'BAD_REQUEST' },
    { input: { omitImage: true }, status: 400, code: 'BAD_REQUEST' },
    { input: { imageText: 'not-a-file' }, status: 400, code: 'BAD_REQUEST' },
    { input: { bytes: new Uint8Array() }, status: 400, code: 'BAD_REQUEST' },
    { input: { bytes: new Uint8Array(2 * 1024 * 1024 + 1) }, status: 413, code: 'PAYLOAD_TOO_LARGE' },
    { input: { contentLength: '99999999999999999999999999999' }, status: 413, code: 'PAYLOAD_TOO_LARGE' },
    { input: { contentLength: '-1' }, status: 400, code: 'BAD_REQUEST' },
    { input: { bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), mime: 'image/png' }, status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' },
    { input: { bytes: new Uint8Array([137, 80, 78, 71]), mime: 'image/webp' }, status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' },
    { input: { bytes: new TextEncoder().encode('plain text'), mime: 'image/jpeg' }, status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' },
    { input: { bytes: WEBP.subarray(0, 11) }, status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' },
    { input: { bytes: WEBP, mime: 'image/jpeg' }, status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' },
    { input: { bytes: JPEG, mime: 'application/octet-stream' }, status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' },
  ])('rejects invalid requests with $status $code before fetch', async ({ input, status, code }) => {
    const fetchImpl = provider();
    const response = await run(multipart(input), fetchImpl, { allowedOrigin: 'https://example.com' });
    expect(response.status).toBe(status);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://example.com');
    expect(await body(response)).toMatchObject({ error: { code } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(['0', '5001', '-1', '1.5', '', ' ', '1e2', '0x10', 'NaN', 'Infinity'])('rejects invalid notes %j before fetch', async (notes) => {
    const fetchImpl = provider();
    const response = await run(multipart({ notes }), fetchImpl);
    expect(response.status).toBe(400);
    expect(await body(response)).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(['application/json', 'multipart/form-data-invalid'])('rejects non-multipart %s', async (contentType) => {
    const fetchImpl = provider();
    const response = await run(new Request('https://api.example.com', { method: 'POST',
      headers: { 'X-Browser-Id': BROWSER_ID, 'Content-Type': contentType }, body: '{}' }), fetchImpl);
    expect(response.status).toBe(415);
    expect(await body(response)).toMatchObject({ error: { code: 'UNSUPPORTED_MEDIA_TYPE' } });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(response.headers.has('Access-Control-Allow-Origin')).toBe(false);
  });

  it('rejects a malformed multipart body', async () => {
    const response = await run(new Request('https://api.example.com', { method: 'POST',
      headers: { 'X-Browser-Id': BROWSER_ID, 'Content-Type': 'multipart/form-data' }, body: 'invalid' }));
    expect(response.status).toBe(400);
    expect(await body(response)).toMatchObject({ error: { code: 'BAD_REQUEST' } });
  });

  it.each(['notes', 'songId'])('rejects a blob-valued %s field', async (field) => {
    const form = new FormData();
    form.set('image', new Blob([WEBP], { type: 'image/webp' }));
    form.set(field, new Blob(['100']));
    const response = await run(new Request('https://api.example.com', { method: 'POST', headers: { 'X-Browser-Id': BROWSER_ID }, body: form }));
    expect(response.status).toBe(400);
    await body(response);
  });

  it('sanitizes config and resolver failures', async () => {
    const env = environment();
    delete env.GEMINI_API_KEY;
    const fetchImpl = provider();
    expect((await body(await run(multipart(), fetchImpl, {}, env))).ocrStatus).toBe('failed');
    expect(fetchImpl).not.toHaveBeenCalled();
    const response = await run(multipart({ songId: 'song-1' }), fetchImpl, {
      resolveNotesBySongId: async () => { throw new Error(environment().OCR_SIGNING_SECRET); },
    });
    expect(response.status).toBe(422);
    expect((await body(response)).ocrStatus).toBe('failed');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('signed OCR token primitives', () => {
  const input = { imageSha256: 'ab'.repeat(32), exScore: 190, missCount: 5 };
  const secret = 'independent-test-signing-secret';

  // Independent wire-format producer exercises correctly signed but invalid payloads.
  async function rawToken(payload: unknown): Promise<string> {
    const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const encoded = encode(new TextEncoder().encode(JSON.stringify(payload)));
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return `${encoded}.${encode(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(encoded))))}`;
  }

  it('hashes bytes using standard SHA-256', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('produces canonical base64url JSON plus a 32-byte HMAC and a 15-minute expiry', async () => {
    expect(OCR_TOKEN_TTL_SECONDS).toBe(900);
    const token = await signOcrToken(input, secret, { nowMs: NOW + 999 });
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    const payload = { v: 1, ...input, verified: true, exp: NOW / 1000 + 900 };
    expect(token).toBe(await rawToken(payload));
    expect(await verifyOcrToken(token, input, secret, { nowMs: NOW })).toEqual({ ok: true, payload });
    expect(await verifyOcrToken(token, input, secret, { nowMs: NOW + 899999 })).toMatchObject({ ok: true });
    expect(await verifyOcrToken(token, input, secret, { nowMs: NOW + 900000 })).toEqual({ ok: false, reason: 'EXPIRED' });
  });

  it('supports a custom TTL and rejects expired tokens', async () => {
    const token = await signOcrToken(input, secret, { nowMs: NOW, ttlSeconds: 1 });
    expect(await verifyOcrToken(token, input, secret, { nowMs: NOW + 1000 })).toEqual({ ok: false, reason: 'EXPIRED' });
  });

  it('rejects tampering and a different signing key', async () => {
    const token = await signOcrToken(input, secret, { nowMs: NOW });
    const [payload, signature] = token.split('.') as [string, string];
    const alteredSignature = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
    expect(await verifyOcrToken(`${payload}.${alteredSignature}`, input, secret, { nowMs: NOW })).toEqual({ ok: false, reason: 'INVALID_SIGNATURE' });
    const alteredPayload = btoa(atob(payload.replace(/-/g, '+').replace(/_/g, '/')).replace('190', '191')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(await verifyOcrToken(`${alteredPayload}.${signature}`, input, secret, { nowMs: NOW })).toEqual({ ok: false, reason: 'INVALID_SIGNATURE' });
    expect(await verifyOcrToken(token, input, 'wrong-key', { nowMs: NOW })).toEqual({ ok: false, reason: 'INVALID_SIGNATURE' });
  });

  it.each([
    { imageSha256: 'cd'.repeat(32) }, { exScore: 191 }, { missCount: 6 }, { missCount: null },
  ])('rejects exact-match violations %j', async (override) => {
    const token = await signOcrToken(input, secret, { nowMs: NOW });
    expect(await verifyOcrToken(token, { ...input, ...override }, secret, { nowMs: NOW })).toEqual({ ok: false, reason: 'MISMATCH' });
  });

  it.each(['', 'abc', '.', 'a.b.c', '%.abc', 'abc.=', 'A.A', 'e30=.AAAA', 'a'.repeat(4097)])('rejects invalid format %j', async (token) => {
    expect(await verifyOcrToken(token, input, secret, { nowMs: NOW })).toEqual({ ok: false, reason: 'INVALID_FORMAT' });
  });

  it.each([
    { v: 2 }, { verified: false }, { imageSha256: 'invalid' }, { imageSha256: 'AB'.repeat(32) },
    { exScore: -1 }, { exScore: 1.5 }, { exScore: '190' }, { missCount: null }, { missCount: -1 },
    { exp: '1800000900' }, { exp: 1.5 }, { exp: -1 }, { extra: true },
  ])('rejects correctly signed invalid payload %j', async (override) => {
    const token = await rawToken({ v: 1, ...input, verified: true, exp: NOW / 1000 + 900, ...override });
    expect(await verifyOcrToken(token, input, secret, { nowMs: NOW })).toEqual({ ok: false, reason: 'INVALID_PAYLOAD' });
  });

  it('rejects correctly signed missing fields', async () => {
    expect(await verifyOcrToken(await rawToken({ v: 1, verified: true }), input, secret, { nowMs: NOW })).toEqual({ ok: false, reason: 'INVALID_PAYLOAD' });
  });

  it('rejects signing invalid input or a blank key', async () => {
    await expect(signOcrToken({ ...input, missCount: -1 }, secret)).rejects.toThrow('Invalid token input');
    await expect(signOcrToken(input, secret, { ttlSeconds: 1.5 })).rejects.toThrow('Invalid token input');
    await expect(signOcrToken(input, secret, { nowMs: NaN })).rejects.toThrow('Invalid token input');
    await expect(signOcrToken(input, ' ')).rejects.toThrow('Signing key is unavailable');
  });
});
