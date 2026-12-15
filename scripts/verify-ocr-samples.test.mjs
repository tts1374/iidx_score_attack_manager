import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { deflateSync } from 'node:zlib';
import {
  DEFAULT_GEMINI_MODEL, DEFAULT_OCR_TIMEOUT_MS, DEFAULT_MAX_LONG_EDGE_PX, DEFAULT_WEBP_QUALITY,
  OCR_SYSTEM_INSTRUCTION, OCR_USER_PROMPT, OCR_RESPONSE_SCHEMA, MAX_IMAGE_BYTES,
  verifyOcrNumbers, parseExpected, loadApiKey, validateOcrResponse, detectImageBackend,
  prepareImage, buildGeminiRequest, callGemini, aggregateResults, createReport,
  renderMarkdown, benchmarkExitCode, parseArgs, initTemplate, runBenchmark, main,
} from './verify-ocr-samples.mjs';

const execute = promisify(execFile);
const cli = resolve('scripts/verify-ocr-samples.mjs');
const actual = { exScore: 2000, missCount: 3, pgreat: 900, great: 200, good: 10, bad: 1, poor: 2,
  detectedSide: '1P', detectedEnv: 'AC', playOption: '正規', confidence: 'high' };
const expected = { exScore: 2000, missCount: 3, detectedSide: '1P', detectedEnv: 'AC', playOption: '正規' };
const sample = { file: 'result.png', category: 'ac_1p', expected };
const secret = 'test-only-secret-never-print';

// Build real PNGs with Node only, so image smoke tests do not depend on fixture files.
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, checksum]);
}
function png(width, height) {
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const scanlines = Buffer.alloc((width * 3 + 1) * height, 100);
  for (let y = 0; y < height; y++) scanlines[y * (width * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(scanlines)), chunk('IEND', Buffer.alloc(0))]);
}
const image = { bytes: png(10, 10), mimeType: 'image/png' };
function webpSize(bytes) {
  for (let offset = 12; offset < bytes.length; ) {
    const type = bytes.toString('ascii', offset, offset + 4);
    if (type === 'VP8 ') return [bytes.readUInt16LE(offset + 14) & 0x3fff, bytes.readUInt16LE(offset + 16) & 0x3fff];
    if (type === 'VP8X') return [bytes.readUIntLE(offset + 12, 3) + 1, bytes.readUIntLE(offset + 15, 3) + 1];
    if (type === 'VP8L') {
      const bits = bytes.readUInt32LE(offset + 9);
      return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    }
    const size = bytes.readUInt32LE(offset + 4); offset += 8 + size + (size % 2);
  }
  throw new Error('No WebP dimensions');
}
async function temporary(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'iidx-ocr-test-'));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
const response = (value, status = 200) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] } }] }), { status });
const options = (fetchImpl) => ({ apiKey: secret, fetchImpl });

test('exported constants, schema and disambiguation contract', () => {
  assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-3.5-flash-lite');
  assert.equal(DEFAULT_OCR_TIMEOUT_MS, 12000);
  assert.equal(DEFAULT_MAX_LONG_EDGE_PX, 1080);
  assert.equal(DEFAULT_WEBP_QUALITY, 82);
  for (const text of ['1P / 2P LAYOUT MIRRORING', 'CURRENT SCORE vs BEST SCORE', 'IGNORE RIVAL LIST & RIVAL TOP', 'JUDGE BREAKDOWN', 'PLAY OPTION DETECTION', 'UNREADABLE / MISSING VALUES']) assert.ok(OCR_SYSTEM_INSTRUCTION.includes(text));
  assert.equal((OCR_SYSTEM_INSTRUCTION.match(/^\d\. /gm) ?? []).length, 6);
  for (const text of ['Both first and second rows are printed GREAT, not PGREAT', 'NEVER set pgreat to null',
    'Row 1 top GREAT -> pgreat', 'Row 2 second GREAT -> great', 'Row 3 GOOD -> good', 'Row 4 BAD -> bad', 'Row 5 POOR -> poor',
    'NEVER copy the POOR number into BAD', 'BAD=0 with POOR=1 or 2', 'F-COMBO or COMBO BREAK 0', 'empty POOR',
    'NEVER assume missCount=0 or poor=0', '8 (middle horizontal bar)', '0 (empty middle)']) assert.ok(OCR_SYSTEM_INSTRUCTION.includes(text));
  for (const text of ['top GREAT to pgreat', 'second GREAT to great', 'strict row alignment for BAD vs POOR', 'Never assume zero MISS COUNT or POOR from F-COMBO']) assert.ok(OCR_USER_PROMPT.includes(text));
  assert.equal(OCR_RESPONSE_SCHEMA.type, 'OBJECT');
  assert.equal(OCR_RESPONSE_SCHEMA.required.includes('good'), false);
  assert.equal(OCR_RESPONSE_SCHEMA.properties.exScore.description, 'Current play EX SCORE (cyan/current side)');
  const body = buildGeminiRequest(image);
  assert.deepEqual(body.systemInstruction, { parts: [{ text: OCR_SYSTEM_INSTRUCTION }] });
  assert.deepEqual(body.contents, [{ role: 'user', parts: [{ inlineData: { mimeType: image.mimeType, data: image.bytes.toString('base64') } }, { text: OCR_USER_PROMPT }] }]);
  assert.deepEqual(body.generationConfig, { temperature: 0, responseMimeType: 'application/json', responseSchema: OCR_RESPONSE_SCHEMA });
  assert.throws(() => buildGeminiRequest({ bytes: image.bytes, mimeType: 'image/webp' }));
});

test('number verification: exact match, full combo, null, mismatch and invalid numbers', () => {
  assert.deepEqual(verifyOcrNumbers(actual), { exScoreFormulaMatch: true, missCountFormulaMatch: true, verified: true });
  assert.equal(verifyOcrNumbers({ ...actual, missCount: 0, bad: 0, poor: 0 }).verified, true);
  assert.equal(verifyOcrNumbers({ ...actual, exScore: 1999 }).verified, false);
  for (const key of ['exScore', 'missCount', 'pgreat', 'great', 'bad', 'poor']) {
    for (const value of [null, undefined, -1, 1.5, NaN, Infinity, '0']) assert.equal(verifyOcrNumbers({ ...actual, [key]: value }).verified, false);
  }
});

test('expected JSON accepts arrays, optional values, null edges and rejects invalid data', () => {
  for (const input of [[sample], { samples: [sample] }]) assert.deepEqual(parseExpected(JSON.stringify(input)), [sample]);
  assert.equal(parseExpected(JSON.stringify([{ file: 'no-play.png', expected: { exScore: null, missCount: null } }]))[0].expected.exScore, null);
  const bad = [null, {}, [], { samples: {} }, [sample, sample], [{ ...sample, file: '../outside.png' }],
    [{ ...sample, file: 'C:\\outside.png' }], [{ ...sample, file: '/outside.png' }], [{ ...sample, category: 1 }],
    [{ ...sample, expected: { exScore: 10 } }], [{ ...sample, expected: { exScore: '10', missCount: 0 } }],
    [{ ...sample, expected: { exScore: -1, missCount: 0 } }], [{ ...sample, expected: { ...expected, detectedSide: '3P' } }],
    [{ ...sample, expected: { ...expected, mystery: 0 } }]];
  for (const input of bad) assert.throws(() => parseExpected(JSON.stringify(input)));
  assert.throws(() => parseExpected('{broken'));
});

test('response validation enforces types, enums, required fields and optional good', () => {
  assert.deepEqual(validateOcrResponse(actual), actual);
  const { good, ...withoutGood } = actual;
  assert.deepEqual(validateOcrResponse(withoutGood), withoutGood);
  for (const field of OCR_RESPONSE_SCHEMA.required) {
    const value = { ...actual }; delete value[field]; assert.throws(() => validateOcrResponse(value));
  }
  for (const [key, value] of [['exScore', '2000'], ['bad', -1], ['good', 0.5], ['detectedSide', '3P'], ['detectedEnv', 'CS'], ['playOption', 'OFF'], ['confidence', 'HIGH'], ['extra', secret]]) assert.throws(() => validateOcrResponse({ ...actual, [key]: value }));
});

test('all five metrics, null strict equality, categories, detections and false verification', () => {
  const results = [
    { ...sample, actual, verified: true, ocrStatus: 'verified', responseTimeMs: 100 },
    { ...sample, file: 'wrong.png', actual: { ...actual, exScore: 1999 }, verified: true, ocrStatus: 'verified', responseTimeMs: 200 },
    { file: 'edge.png', category: 'edge_noplay', expected: { exScore: null, missCount: null }, actual: { exScore: null, missCount: null }, verified: false, ocrStatus: 'mismatch', responseTimeMs: 300 },
    { file: 'error.png', category: 'edge_noplay', expected: { exScore: null, missCount: null }, verified: false, ocrStatus: 'failed', responseTimeMs: 400, error: 'Invalid OCR JSON or response fields' },
  ];
  const s = aggregateResults(results);
  assert.deepEqual(s.exScore, { matched: 2, total: 4, rate: 0.5 });
  assert.deepEqual(s.exScoreNumeric, { matched: 1, total: 2, rate: 0.5 });
  assert.equal(s.missCount.rate, 0.75); assert.equal(s.verification.rate, 0.5);
  assert.equal(s.falseVerifiedCount, 1);
  assert.deepEqual(s.latency, { count: 4, meanMs: 250, p50Ms: 250, p95Ms: 400, maxMs: 400 });
  const report = createReport(results);
  assert.equal(report.categories.ac_1p.falseVerifiedCount, 1);
  assert.equal(report.summary.detections.detectedSide.rate, 1);
  assert.equal(report.results[1].falseVerified, true);
  assert.deepEqual(report.results[1].differences, [{ field: 'exScore', expected: 2000, actual: 1999 }]);
  const md = renderMarkdown(report);
  for (const text of ['EX SCORE numeric', 'False verified', 'p50 / p95 / max', 'wrong.png', 'expected=2000, actual=1999', 'Invalid OCR JSON']) assert.ok(md.includes(text));
  assert.equal(benchmarkExitCode(report), 1);
  const mismatch = createReport([{ ...results[0], actual: { ...actual, missCount: 4 }, verified: false, ocrStatus: 'mismatch', responseTimeMs: 4000 }]);
  assert.equal(benchmarkExitCode(mismatch), 0); assert.equal(benchmarkExitCode(mismatch, true), 1);
  assert.equal(benchmarkExitCode(createReport([results[0]]), true), 0);
  assert.equal(aggregateResults([]).latency.meanMs, null);
  assert.equal(benchmarkExitCode(createReport([], { dryRun: true }), true), 0);
});

test('Gemini 200 client sends key only in header and validates exact request', async () => {
  let calls = 0;
  const result = await callGemini(image, { ...options(async (url, init) => {
    calls++;
    assert.ok(url.endsWith('/gemini-3.5-flash-lite:generateContent'));
    assert.equal(url.includes(secret), false); assert.equal(url.includes('?'), false);
    assert.equal(init.headers['x-goog-api-key'], secret); assert.ok(init.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(init.body), buildGeminiRequest(image));
    return response(actual);
  }), now: (() => { let time = 0; return () => (time += 120); })() });
  assert.equal(calls, 1); assert.equal(result.ocrStatus, 'verified'); assert.equal(result.responseTimeMs, 120);
  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal((await callGemini(image, options(async () => response({ ...actual, exScore: 1999 })))).ocrStatus, 'mismatch');
  const wrong = await callGemini(image, options(async () => response({ ...actual, exScore: 2002, pgreat: 901 })));
  assert.equal(wrong.verified, true);
  assert.equal(createReport([{ ...sample, ...wrong }]).summary.falseVerifiedCount, 1);
});

test('429, HTTP errors and timeout never retry; 503 retries can be disabled safely', async () => {
  for (const status of [429, 503, 400, 500]) {
    let calls = 0;
    const result = await callGemini(image, { ...options(async () => { calls++; return new Response(secret, { status }); }), retry503: 0 });
    assert.equal(calls, 1); assert.equal(result.ocrStatus, [429, 503].includes(status) ? 'rate_limited' : 'failed');
    assert.equal(JSON.stringify(result).includes(secret), false);
  }
  for (const name of ['TimeoutError', 'AbortError', 'Error']) {
    let calls = 0;
    const result = await callGemini(image, options(async () => { calls++; const error = new Error(secret); error.name = name; throw error; }));
    assert.equal(calls, 1); assert.equal(result.ocrStatus, name === 'Error' ? 'failed' : 'rate_limited');
    assert.equal(JSON.stringify(result).includes(secret), false);
  }
  let calls = 0;
  const result = await callGemini(image, { ...options(async (_url, { signal }) => {
    calls++;
    return new Promise((_resolve, reject) => {
      const keepAlive = setTimeout(() => reject(new Error('unexpected timeout')), 1000);
      signal.addEventListener('abort', () => { clearTimeout(keepAlive); reject(signal.reason); }, { once: true });
    });
  }), timeoutMs: 10 });
  assert.equal(calls, 1); assert.equal(result.ocrStatus, 'rate_limited');
});

test('503 retries once by default with new signal, header-only key, and cumulative latency', async () => {
  let calls = 0; let elapsed = 0;
  const waits = []; const signals = []; const unavailable = new Response(secret, { status: 503 });
  const result = await callGemini(image, { ...options(async (url, init) => {
    calls++; elapsed += 100; signals.push(init.signal);
    assert.equal(url.includes(secret), false); assert.equal(init.headers['x-goog-api-key'], secret);
    return calls === 1 ? unavailable : response(actual);
  }), wait: async (ms) => { waits.push(ms); elapsed += ms; }, now: () => elapsed });
  assert.equal(calls, 2); assert.equal(result.attempts, 2); assert.deepEqual(waits, [500]);
  assert.equal(new Set(signals).size, 2); assert.equal(unavailable.bodyUsed, true);
  assert.equal(result.ocrStatus, 'verified'); assert.equal(result.responseTimeMs, 700);
  assert.equal(JSON.stringify(result).includes(secret), false);
});

test('503 retry budget is bounded, including zero and max, and never leaks response bodies', async () => {
  for (const retry503 of [0, 1, 2, 5]) {
    let calls = 0; const waits = [];
    const result = await callGemini(image, { ...options(async () => { calls++; return new Response(secret, { status: 503 }); }),
      retry503, wait: async (ms) => { waits.push(ms); } });
    assert.equal(calls, retry503 + 1); assert.equal(result.attempts, calls);
    assert.deepEqual(waits, [500, 1000, 2000, 4000, 8000].slice(0, retry503));
    assert.equal(result.ocrStatus, 'rate_limited'); assert.equal(result.error, 'HTTP 503');
    assert.equal(JSON.stringify(result).includes(secret), false);
  }
  for (const retry503 of [-1, 0.5, 6, Infinity, '1', null]) await assert.rejects(callGemini(image, { apiKey: secret, retry503 }), /Invalid numeric/);
});

test('503 followed by 429, 404, 500, timeout, transport error or malformed JSON stops immediately', async () => {
  for (const next of [429, 404, 500, 'timeout', 'transport', 'malformed']) {
    let calls = 0; const waits = [];
    const result = await callGemini(image, { ...options(async () => {
      calls++;
      if (calls === 1) return new Response(secret, { status: 503 });
      if (typeof next === 'number') return new Response(secret, { status: next });
      if (next === 'malformed') return new Response(secret);
      const error = new Error(secret); error.name = next === 'timeout' ? 'TimeoutError' : 'Error'; throw error;
    }), retry503: 5, wait: async (ms) => { waits.push(ms); } });
    assert.equal(calls, 2); assert.deepEqual(waits, [500]);
    assert.equal(result.ocrStatus, next === 429 || next === 'timeout' ? 'rate_limited' : 'failed');
    assert.equal(JSON.stringify(result).includes(secret), false);
  }
  for (const status of [429, 400, 404, 500]) {
    let calls = 0;
    await callGemini(image, { ...options(async () => { calls++; return new Response(secret, { status }); }), retry503: 5,
      wait: async () => assert.fail('Non-503 must never back off') });
    assert.equal(calls, 1);
  }
});

test('broken provider JSON, malformed envelopes, enums and missing fields fail safely', async () => {
  const { exScore, ...missing } = actual;
  for (const fetchImpl of [
    async () => new Response(secret),
    async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: secret }] } }] })),
    async () => response({ ...actual, detectedSide: secret }),
    async () => response(missing), async () => new Response('{}'),
    async () => ({ ok: true, json: async () => { throw new Error(secret); } }),
  ]) {
    const result = await callGemini(image, options(fetchImpl));
    assert.equal(result.ocrStatus, 'failed');
    assert.equal(JSON.stringify(result).includes(secret), false);
    assert.equal(renderMarkdown(createReport([{ ...sample, ...result }])).includes(secret), false);
  }
});

test('environment/file precedence, dotenv quotes/comments, missing keys and placeholders', async () => temporary(async (dir) => {
  const envFile = join(dir, '.dev.vars');
  await writeFile(envFile, `OTHER=unrelated\nGEMINI_API_KEY="${secret}" # local\n`, 'utf8');
  assert.equal(await loadApiKey({ env: {}, envFile }), secret);
  assert.equal(await loadApiKey({ env: { GEMINI_API_KEY: 'environment-key' }, envFile }), 'environment-key');
  for (const value of ['', 'replace-with-local-gemini-api-key', '  ', 'your-api-key', 'placeholder']) {
    await writeFile(envFile, `GEMINI_API_KEY=${value}\n`, 'utf8');
    await assert.rejects(loadApiKey({ env: {}, envFile }), /empty or a placeholder/);
  }
  await writeFile(envFile, `export GEMINI_API_KEY='${secret}'\n`, 'utf8');
  assert.equal(await loadApiKey({ env: {}, envFile }), secret);
  await assert.rejects(loadApiKey({ env: { GEMINI_API_KEY: 'replace-with-local-gemini-api-key' }, envFile }));
  await writeFile(envFile, `GEMINI_API_KEY=${secret} # comment\n`, 'utf8');
  assert.equal(await loadApiKey({ env: {}, envFile }), secret);
  await assert.rejects(loadApiKey({ env: {}, envFile: join(dir, 'missing') }), /not configured/);
}));

test('backend discovery fallback and readable absence error; conversion errors omit stderr', async () => {
  const calls = [];
  assert.equal(await detectImageBackend(async (command) => { calls.push(command); if (command === 'ffmpeg') throw new Error(secret); }), 'pillow');
  assert.deepEqual(calls, ['ffmpeg', 'python']);
  assert.equal(await detectImageBackend(async (command) => { if (command !== 'magick') throw new Error(secret); }), 'magick');
  await assert.rejects(detectImageBackend(async () => { throw new Error(secret); }), /No WebP converter/);
  await temporary(async (dir) => {
    const file = join(dir, 'image.png'); await writeFile(file, image.bytes);
    await assert.rejects(prepareImage(file, { backend: 'ffmpeg', execute: async () => { throw new Error(secret); } }), (error) => !error.message.includes(secret) && error.message.includes('Image conversion failed'));
    await assert.rejects(prepareImage(file, { quality: 101 }));
    await assert.rejects(prepareImage(join(dir, 'missing'), { noCompress: true }), /missing/);
    await writeFile(file, 'invalid', 'utf8');
    await assert.rejects(prepareImage(file, { noCompress: true }), /Unsupported image/);
  });
});

test('image smoke: real WebP, <=1080px, preserved aspect, no upscale, adjustable settings', async (t) => temporary(async (dir) => {
  const backend = await detectImageBackend();
  t.diagnostic(`WebP backend: ${backend}`);
  for (const [width, height, edge] of [[2160, 1440, 1080], [40, 20, 1080], [60, 120, 30]]) {
    const file = join(dir, `${width}.png`); await writeFile(file, png(width, height));
    const converted = await prepareImage(file, { backend, maxLongEdge: edge, quality: 82 });
    assert.equal(converted.mimeType, 'image/webp'); assert.equal(converted.backend, backend);
    assert.equal(converted.byteLength, converted.bytes.length);
    const [w, h] = webpSize(converted.bytes);
    assert.ok(Math.max(w, h) <= edge); assert.ok(w <= width && h <= height);
    assert.ok(Math.abs(w / h - width / height) < 0.02);
    if (width === 40) assert.deepEqual([w, h], [40, 20]);
    buildGeminiRequest(converted);
  }
  const large = Buffer.concat([image.bytes, Buffer.alloc(MAX_IMAGE_BYTES)]);
  const file = join(dir, 'large.png'); await writeFile(file, large);
  const uncompressed = await prepareImage(file, { noCompress: true });
  assert.equal(uncompressed.backend, 'none'); assert.equal(uncompressed.exceeds2MB, true);
}));

test('CLI option validation, template overwrite protection and help without key/network', async () => temporary(async (dir) => {
  for (const args of [['--unknown'], ['--quality', '101'], ['--quality', '0'], ['--timeout-ms', '-1'], ['--max-edge', '1.1'], ['--dir'], ['--dry-run', '--dry-run'], ['--force'], ['--init-template', '--dry-run']]) assert.throws(() => parseArgs(args));
  assert.equal(parseArgs(['--no-compress', '--strict']).noCompress, true);
  assert.equal(parseArgs(['--init-template', '--dir', dir]).initTemplate, dir);
  assert.equal(parseArgs([]).retry503, 1); assert.equal(parseArgs([]).delayMs, 0);
  assert.equal(parseArgs([]).model, 'gemini-3.5-flash-lite'); assert.equal(parseArgs([]).timeoutMs, 12000);
  assert.equal(parseArgs(['--retry-503', '0']).retry503, 0); assert.equal(parseArgs(['--retry-503', '5']).retry503, 5);
  assert.equal(parseArgs(['--delay-ms', '0']).delayMs, 0); assert.equal(parseArgs(['--delay-ms', '6000']).delayMs, 6000);
  for (const args of [['--retry-503'], ['--retry-503', '-1'], ['--retry-503', '1.5'], ['--retry-503', '6'], ['--retry-503', 'NaN'],
    ['--delay-ms'], ['--delay-ms', '-1'], ['--delay-ms', '1.5'], ['--delay-ms', '2147483648'], ['--delay-ms', 'Infinity']]) assert.throws(() => parseArgs(args));
  await initTemplate(dir);
  await assert.rejects(initTemplate(dir), /--force/); await initTemplate(dir, true);
  assert.equal(parseExpected(await readFile(join(dir, 'expected.json'), 'utf8')).length, 1);
  const help = await execute(process.execPath, [cli, '--help']);
  for (const text of ['--dry-run', 'Expected format', 'gemini-3.5-flash-lite', '12000', '--retry-503', '--delay-ms']) assert.ok(help.stdout.includes(text));
}));

test('batch pacing waits only between samples, propagates retries and skips waits in dry runs', async () => temporary(async (dir) => {
  await writeFile(join(dir, 'result.png'), image.bytes); await writeFile(join(dir, 'second.png'), image.bytes);
  await writeFile(join(dir, 'expected.json'), JSON.stringify([sample, { ...sample, file: 'second.png' }]), 'utf8');
  const opts = { dir, noCompress: true, env: { GEMINI_API_KEY: secret }, delayMs: 6000 };
  const events = []; let calls = 0;
  const report = await runBenchmark(opts, { fetchImpl: async () => {
    calls++; events.push(`fetch:${calls}`); return calls === 1 ? new Response(secret, { status: 503 }) : response(actual);
  }, wait: async (ms) => { events.push(`wait:${ms}`); } });
  assert.deepEqual(events, ['fetch:1', 'wait:500', 'fetch:2', 'wait:6000', 'fetch:3']);
  assert.deepEqual(report.results.map((row) => row.attempts), [2, 1]);
  assert.equal(report.summary.executionErrorCount, 0); assert.equal(JSON.stringify(report).includes(secret), false);
  const waits = [];
  const withoutRetries = await runBenchmark({ ...opts, retry503: 0 }, {
    fetchImpl: async () => new Response(secret, { status: 503 }), wait: async (ms) => { waits.push(ms); },
  });
  assert.deepEqual(waits, [6000]); assert.equal(withoutRetries.summary.executionErrorCount, 2);
  await runBenchmark({ ...opts, delayMs: 0 }, { fetchImpl: async () => response(actual), wait: async () => assert.fail('Zero delay must not wait') });
  const dry = await runBenchmark({ ...opts, dryRun: true }, {
    fetchImpl: async () => assert.fail('Dry run must not fetch'), wait: async () => assert.fail('Dry run must not wait'),
  });
  assert.equal(dry.results.length, 2);
  for (const settings of [{ retry503: -1 }, { retry503: 6 }, { delayMs: -1 }, { delayMs: 0.5 }]) await assert.rejects(runBenchmark({ ...opts, ...settings }), /Invalid numeric batch option/);
}));

test('CLI init-template -> image -> dry-run -> reports, no credentials and temp cleanup', async () => {
  let removed;
  await temporary(async (dir) => {
    removed = dir;
    await execute(process.execPath, [cli, '--init-template', dir]);
    await writeFile(join(dir, 'result.png'), png(1440, 2160));
    const outJson = join(dir, 'report.json'); const outMd = join(dir, 'report.md');
    const result = await execute(process.execPath, [cli, '--dir', dir, '--dry-run', '--out-json', outJson, '--out-md', outMd], { env: { ...process.env, GEMINI_API_KEY: 'replace-with-local-gemini-api-key' } });
    assert.ok(result.stdout.includes('Payloads validated locally'));
    const report = JSON.parse(await readFile(outJson, 'utf8'));
    assert.equal(report.dryRun, true); assert.equal(report.summary, null);
    assert.equal(report.results[0].ocrStatus, 'dry_run'); assert.equal(report.results[0].backend, await detectImageBackend());
    const markdown = await readFile(outMd, 'utf8'); assert.ok(markdown.includes('dry run'));
    assert.equal(result.stdout.includes('replace-with-local-gemini-api-key'), false);
    for (const file of [outJson, outMd]) {
      const bytes = await readFile(file); assert.notEqual(bytes.subarray(0, 3).toString('hex'), 'efbbbf'); assert.equal(bytes.includes(13), false);
    }
    await assert.rejects(execute(process.execPath, [cli, '--dir', dir, '--dry-run', '--out-json', join(dir, 'expected.json')]));
    await rm(join(dir, 'result.png'));
    await assert.rejects(execute(process.execPath, [cli, '--dir', dir, '--dry-run']));
  });
  await assert.rejects(access(removed));
});

test('benchmark mocks, dry-run never fetches, all images preflight before requests, metadata scrub', async () => temporary(async (dir) => {
  await writeFile(join(dir, 'result.png'), image.bytes);
  const envFile = join(dir, '.dev.vars'); await writeFile(envFile, `GEMINI_API_KEY=${secret}\n`, 'utf8');
  await writeFile(join(dir, 'expected.json'), JSON.stringify({ samples: [{ ...sample, note: secret }] }), 'utf8');
  let calls = 0;
  const opts = { dir, noCompress: true, env: {}, envFile };
  const report = await runBenchmark(opts, { fetchImpl: async () => { calls++; return response(actual); } });
  assert.equal(calls, 1); assert.equal(report.summary.exScore.rate, 1);
  assert.equal(JSON.stringify(report).includes(secret), false); assert.equal(renderMarkdown(report).includes(secret), false);
  await runBenchmark({ ...opts, dryRun: true }, { fetchImpl: async () => { throw new Error('Dry run must not call fetch'); } });
  await writeFile(join(dir, 'expected.json'), JSON.stringify([sample, { ...sample, file: 'missing.png' }]), 'utf8');
  calls = 0;
  await assert.rejects(runBenchmark(opts, { fetchImpl: async () => { calls++; return response(actual); } }), /missing/);
  assert.equal(calls, 0);
}));

test('main logs, report files and errors never expose mocked API secrets', async () => temporary(async (dir) => {
  const sensitive = 'test-only-quote"-and-backslash\\-secret';
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GEMINI_API_KEY;
  const originalLog = console.log; const originalError = console.error;
  const messages = [];
  const outJson = join(dir, 'report.json'); const outMd = join(dir, 'report.md');
  try {
    process.env.GEMINI_API_KEY = sensitive;
    console.log = (...args) => messages.push(args.join(' '));
    console.error = (...args) => messages.push(args.join(' '));
    await writeFile(join(dir, 'result.png'), image.bytes);
    await writeFile(join(dir, 'expected.json'), JSON.stringify([{ ...sample, note: sensitive, category: sensitive }]), 'utf8');
    globalThis.fetch = async () => response(actual);
    assert.equal(await main(['--dir', dir, '--no-compress', '--out-json', outJson, '--out-md', outMd]), 0);
    for (const text of [await readFile(outJson, 'utf8'), await readFile(outMd, 'utf8'), ...messages]) {
      assert.equal(text.includes(sensitive), false); assert.equal(text.includes(JSON.stringify(sensitive).slice(1, -1)), false);
    }
    globalThis.fetch = async () => { throw new Error(sensitive); };
    assert.equal(await main(['--dir', dir, '--no-compress']), 1);
    assert.equal(await main(['--quality', sensitive]), 1);
    assert.equal(messages.join('\n').includes(sensitive), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = originalKey;
    console.log = originalLog; console.error = originalError;
  }
}));
