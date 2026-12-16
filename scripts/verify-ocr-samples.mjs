#!/usr/bin/env node
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { resolve, join, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as waitMs } from 'node:timers/promises';

const runFile = promisify(execFile);
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_OCR_TIMEOUT_MS = 12000;
export const DEFAULT_MAX_LONG_EDGE_PX = 1440;
export const DEFAULT_WEBP_QUALITY = 85;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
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
    exScore: { type: 'INTEGER', nullable: true, description: 'Current play EX SCORE (cyan/current side)' },
    missCount: { type: 'INTEGER', nullable: true, description: 'Current play MISS COUNT (cyan/current side)' },
    pgreat: { type: 'INTEGER', nullable: true, description: 'PGREAT / JUST GREAT count' },
    great: { type: 'INTEGER', nullable: true, description: 'GREAT count' },
    good: { type: 'INTEGER', nullable: true, description: 'GOOD count' },
    bad: { type: 'INTEGER', nullable: true, description: 'BAD count' },
    poor: { type: 'INTEGER', nullable: true, description: 'POOR count' },
    detectedSide: { type: 'STRING', enum: ['1P', '2P', 'UNKNOWN'] },
    detectedEnv: { type: 'STRING', enum: ['AC', 'INF', 'UNKNOWN'] },
    playOption: { type: 'STRING', enum: ['正規', 'MIRROR', 'RANDOM', 'R-RANDOM', 'S-RANDOM', 'FLIP', 'UNKNOWN'] },
    confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
  },
  required: ['exScore', 'missCount', 'pgreat', 'great', 'bad', 'poor', 'detectedSide', 'detectedEnv', 'playOption', 'confidence'],
};

const own = (obj, key) => Object.hasOwn(obj, key);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export const isNonnegativeInteger = (value) => typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0;
export function verifyOcrNumbers({ exScore, missCount, pgreat, great, bad, poor }) {
  const exScoreFormulaMatch = isNonnegativeInteger(exScore) && isNonnegativeInteger(pgreat) && isNonnegativeInteger(great) && pgreat * 2 + great === exScore;
  const missCountFormulaMatch = isNonnegativeInteger(missCount) && isNonnegativeInteger(bad) && isNonnegativeInteger(poor) && bad + poor === missCount;
  return { exScoreFormulaMatch, missCountFormulaMatch, verified: exScoreFormulaMatch && missCountFormulaMatch };
}

function validField(key, value) {
  const schema = OCR_RESPONSE_SCHEMA.properties[key];
  return schema?.type === 'INTEGER' ? value === null || isNonnegativeInteger(value) : schema?.enum.includes(value) === true;
}

export function validateOcrResponse(value) {
  if (!object(value) || OCR_RESPONSE_SCHEMA.required.some((key) => !own(value, key)) ||
      Object.entries(value).some(([key, field]) => !validField(key, field))) {
    throw new Error('Invalid OCR response fields');
  }
  return value;
}

export function parseExpected(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Expected file must contain valid JSON'); }
  const samples = Array.isArray(data) ? data : data?.samples;
  if (!Array.isArray(samples) || samples.length === 0) throw new Error('Expected file must contain a nonempty samples array');
  const seen = new Set();
  for (const sample of samples) {
    if (!object(sample) || typeof sample.file !== 'string' || !sample.file.trim() ||
        isAbsolute(sample.file) || /^[A-Za-z]:|^[/\\]/.test(sample.file) || sample.file.split(/[/\\]/).includes('..') ||
        seen.has(sample.file) || (sample.category !== undefined && typeof sample.category !== 'string') ||
        (sample.note !== undefined && typeof sample.note !== 'string') || !object(sample.expected) ||
        !own(sample.expected, 'exScore') || !own(sample.expected, 'missCount') ||
        Object.entries(sample.expected).some(([key, value]) => key === 'confidence' || !validField(key, value))) {
      throw new Error('Invalid sample: require unique relative file and expected exScore/missCount; check field types and enums');
    }
    seen.add(sample.file);
  }
  return samples;
}

function usableKey(value) {
  return typeof value === 'string' && value.trim() && !/replace[-_ ]?with|placeholder|your[-_ ].*key|^changeme$/i.test(value);
}
export async function loadApiKey({ env = process.env, envFile = 'packages/public-catalog-api/.dev.vars' } = {}) {
  if (env.GEMINI_API_KEY !== undefined && env.GEMINI_API_KEY !== '') {
    if (!usableKey(env.GEMINI_API_KEY)) throw new Error('GEMINI_API_KEY is empty or a placeholder');
    return env.GEMINI_API_KEY.trim();
  }
  let contents;
  try { contents = await readFile(envFile, 'utf8'); } catch { throw new Error('GEMINI_API_KEY is not configured; set it in the environment or --env-file'); }
  const match = contents.match(/^\s*(?:export\s+)?GEMINI_API_KEY\s*=\s*(.*?)\s*$/m);
  let value = match?.[1] ?? '';
  if (value.startsWith('"') || value.startsWith("'")) {
    const quote = value[0];
    const end = value.indexOf(quote, 1);
    value = end < 0 ? '' : value.slice(1, end);
  } else value = value.replace(/\s+#.*$/, '').trim();
  if (!usableKey(value)) throw new Error('GEMINI_API_KEY is empty or a placeholder');
  return value.trim();
}

export async function detectImageBackend(execute = runFile) {
  for (const [name, command, args] of [
    ['ffmpeg', 'ffmpeg', ['-version']],
    ['pillow', 'python', ['-c', 'from PIL import Image, ImageOps']],
    ['magick', 'magick', ['-version']],
  ]) {
    try { await execute(command, args, { timeout: 10000, windowsHide: true }); return name; } catch { /* Try next local tool. */ }
  }
  throw new Error('No WebP converter found. Install ffmpeg, Python with Pillow, or ImageMagick; use --no-compress only for prepared images');
}

export function detectMimeType(bytes) {
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  throw new Error('Unsupported image; use PNG, JPEG, or WebP');
}

export async function prepareImage(file, { maxLongEdge = DEFAULT_MAX_LONG_EDGE_PX, quality = DEFAULT_WEBP_QUALITY, noCompress = false, backend, execute = runFile } = {}) {
  if (!Number.isInteger(maxLongEdge) || maxLongEdge < 1 || !Number.isInteger(quality) || quality < 1 || quality > 100) throw new Error('Invalid image conversion settings');
  const source = resolve(file);
  let bytes;
  try { bytes = await readFile(source); } catch { throw new Error('Sample image is missing or unreadable'); }
  detectMimeType(bytes);
  let selected = 'none';
  if (!noCompress) {
    selected = backend ?? await detectImageBackend(execute);
    const temp = await mkdtemp(join(tmpdir(), 'iidx-ocr-image-'));
    const output = join(temp, 'image.webp');
    try {
      if (selected === 'ffmpeg') {
        await execute('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', source, '-frames:v', '1', '-vf',
          `scale=w='min(${maxLongEdge},iw)':h='min(${maxLongEdge},ih)':force_original_aspect_ratio=decrease`,
          '-c:v', 'libwebp', '-quality', String(quality), output], { timeout: 30000, windowsHide: true });
      } else if (selected === 'pillow') {
        await execute('python', ['-c', 'from PIL import Image, ImageOps; import sys; im=ImageOps.exif_transpose(Image.open(sys.argv[1])); im.thumbnail((int(sys.argv[3]),int(sys.argv[3]))); im.convert("RGB").save(sys.argv[2],"WEBP",quality=int(sys.argv[4]))', source, output, String(maxLongEdge), String(quality)], { timeout: 30000, windowsHide: true });
      } else if (selected === 'magick') {
        await execute('magick', [source, '-auto-orient', '-thumbnail', `${maxLongEdge}x${maxLongEdge}>`, '-quality', String(quality), output], { timeout: 30000, windowsHide: true });
      } else throw new Error('Unknown converter');
      bytes = await readFile(output);
      if (detectMimeType(bytes) !== 'image/webp') throw new Error('Invalid converter output');
    } catch { throw new Error('Image conversion failed; check the image and local WebP converter'); }
    finally { await rm(temp, { recursive: true, force: true }); }
  }
  return { bytes, mimeType: detectMimeType(bytes), backend: selected, byteLength: bytes.length, exceeds2MB: bytes.length > MAX_IMAGE_BYTES };
}

export function buildGeminiRequest({ bytes, mimeType }) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || detectMimeType(bytes) !== mimeType) throw new Error('Invalid inline image payload');
  return {
    systemInstruction: { parts: [{ text: OCR_SYSTEM_INSTRUCTION }] },
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType, data: bytes.toString('base64') } }, { text: OCR_USER_PROMPT }] }],
    generationConfig: { temperature: 0.0, responseMimeType: 'application/json', responseSchema: OCR_RESPONSE_SCHEMA },
  };
}

export async function callGemini(image, { apiKey, model = DEFAULT_GEMINI_MODEL, timeoutMs = DEFAULT_OCR_TIMEOUT_MS, retry503 = 1, fetchImpl = globalThis.fetch, now = () => performance.now(), wait = waitMs } = {}) {
  if (!usableKey(apiKey)) throw new Error('A real GEMINI_API_KEY is required');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) throw new Error('Invalid timeout');
  if (!isNonnegativeInteger(retry503) || retry503 > 5) throw new Error('Invalid numeric retry-503 option (0..5)');
  const body = JSON.stringify(buildGeminiRequest(image));
  const started = now();
  let attempts = 0;
  const finish = (result) => ({ ...result, attempts, responseTimeMs: Math.max(0, now() - started) });
  for (;;) {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      attempts++;
      const response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey }, body, signal,
      });
      if (response.status === 503 && attempts <= retry503) {
        // Discard the untrusted body and release the connection before retrying.
        if (response.body) await response.body.cancel().catch(() => {});
        await wait(Math.min(500 * 2 ** (attempts - 1), 8000));
        continue;
      }
      if (response.status === 429 || response.status === 503) return finish({ ocrStatus: 'rate_limited', verified: false, error: `HTTP ${response.status}` });
      if (!response.ok) return finish({ ocrStatus: 'failed', verified: false, error: `HTTP ${response.status}` });
      let actual;
      try {
        const envelope = await response.json();
        const parts = envelope?.candidates?.[0]?.content?.parts;
        actual = validateOcrResponse(JSON.parse(parts?.filter((part) => !part.thought).map((part) => part.text ?? '').join('')));
      } catch (error) {
        if (signal.aborted || error?.name === 'TimeoutError' || error?.name === 'AbortError') throw error;
        return finish({ ocrStatus: 'failed', verified: false, error: 'Invalid OCR JSON or response fields' });
      }
      const verification = verifyOcrNumbers(actual);
      return finish({ ocrStatus: verification.verified ? 'verified' : 'mismatch', actual, ...verification });
    } catch (error) {
      const timedOut = signal.aborted || error?.name === 'TimeoutError' || error?.name === 'AbortError';
      return finish({ ocrStatus: timedOut ? 'rate_limited' : 'failed', verified: false, error: timedOut ? 'OCR timeout' : 'OCR request failed' });
    }
  }
}

function matchMetric(results, field, numericOnly = false) {
  const eligible = results.filter((row) => own(row.expected, field) && (!numericOnly || typeof row.expected[field] === 'number'));
  const matched = eligible.filter((row) => row.actual && own(row.actual, field) && row.actual[field] === row.expected[field]).length;
  return { matched, total: eligible.length, rate: eligible.length ? matched / eligible.length : null };
}
export function aggregateResults(results) {
  const times = results.map((row) => row.responseTimeMs).filter((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
  const metric = {
    count: results.length,
    exScore: matchMetric(results, 'exScore'), exScoreNumeric: matchMetric(results, 'exScore', true),
    missCount: matchMetric(results, 'missCount'), missCountNumeric: matchMetric(results, 'missCount', true),
    verification: { matched: results.filter((row) => row.verified === true).length, total: results.length,
      rate: results.length ? results.filter((row) => row.verified === true).length / results.length : null },
    falseVerifiedCount: results.filter((row) => row.verified === true && (row.actual?.exScore !== row.expected.exScore || row.actual?.missCount !== row.expected.missCount)).length,
    latency: { count: times.length, meanMs: times.length ? times.reduce((sum, value) => sum + value, 0) / times.length : null,
      p50Ms: times.length ? (times[Math.floor((times.length - 1) / 2)] + times[Math.ceil((times.length - 1) / 2)]) / 2 : null,
      p95Ms: times.length ? times[Math.ceil(times.length * 0.95) - 1] : null, maxMs: times.at(-1) ?? null },
    detections: Object.fromEntries(['detectedSide', 'detectedEnv', 'playOption'].map((field) => [field, matchMetric(results, field)])),
    executionErrorCount: results.filter((row) => row.ocrStatus === 'failed' || row.ocrStatus === 'rate_limited').length,
  };
  metric.targets = { exScore: metric.exScore.rate !== null && metric.exScore.rate >= 0.95,
    missCount: metric.missCount.rate !== null && metric.missCount.rate >= 0.95,
    falseVerified: metric.falseVerifiedCount === 0, meanLatency: metric.latency.meanMs !== null && metric.latency.meanMs <= 3000 };
  return metric;
}

export function createReport(results, { dryRun = false, model = DEFAULT_GEMINI_MODEL } = {}) {
  const rows = results.map((row) => ({ ...row,
    differences: Object.entries(row.expected).filter(([key, value]) => !row.actual || !own(row.actual, key) || row.actual[key] !== value)
      .map(([field, expected]) => ({ field, expected, actual: row.actual && own(row.actual, field) ? row.actual[field] : 'MISSING' })),
    falseVerified: row.verified === true && (row.actual?.exScore !== row.expected.exScore || row.actual?.missCount !== row.expected.missCount),
  }));
  const categories = [...new Set(rows.map((row) => row.category ?? 'uncategorized'))];
  return { dryRun, model, summary: dryRun ? null : aggregateResults(rows),
    categories: dryRun ? {} : Object.fromEntries(categories.map((category) => [category, aggregateResults(rows.filter((row) => (row.category ?? 'uncategorized') === category))])), results: rows };
}

const percent = (metric) => metric.rate === null ? 'N/A' : `${(metric.rate * 100).toFixed(1)}% (${metric.matched}/${metric.total})`;
const displayMs = (value) => value === null ? 'N/A' : `${value.toFixed(1)} ms`;
const cell = (value) => String(value).replaceAll('|', '\\|').replace(/[\r\n]/g, ' ');
export function renderMarkdown(report) {
  const lines = [`# OCR ${report.dryRun ? 'dry run' : 'benchmark'}`, '', `Model: ${cell(report.model)}`, ''];
  if (report.summary) {
    const s = report.summary;
    lines.push('| Metric | Result | Target |', '| --- | --- | --- |',
      `| EX SCORE all | ${percent(s.exScore)} | ${s.targets.exScore ? 'PASS' : 'FAIL'} >=95% |`,
      `| EX SCORE numeric | ${percent(s.exScoreNumeric)} | informational |`,
      `| MISS COUNT all | ${percent(s.missCount)} | ${s.targets.missCount ? 'PASS' : 'FAIL'} >=95% |`,
      `| MISS COUNT numeric | ${percent(s.missCountNumeric)} | informational |`,
      `| Verified | ${percent(s.verification)} | informational |`,
      `| False verified | ${s.falseVerifiedCount} | ${s.targets.falseVerified ? 'PASS' : 'FAIL'} =0 |`,
      `| Mean latency | ${displayMs(s.latency.meanMs)} | ${s.targets.meanLatency ? 'PASS' : 'FAIL'} <=3000 ms |`,
      `| p50 / p95 / max | ${displayMs(s.latency.p50Ms)} / ${displayMs(s.latency.p95Ms)} / ${displayMs(s.latency.maxMs)} | |`,
      `| Execution errors | ${s.executionErrorCount} | =0 |`, '',
      '| Category | EX all / numeric | MISS | Verified | False verified | Mean / p50 / p95 / max |', '| --- | --- | --- | --- | --- | --- |');
    for (const [category, stats] of Object.entries(report.categories)) lines.push(`| ${cell(category)} | ${percent(stats.exScore)} / ${percent(stats.exScoreNumeric)} | ${percent(stats.missCount)} | ${percent(stats.verification)} | ${stats.falseVerifiedCount} | ${displayMs(stats.latency.meanMs)} / ${displayMs(stats.latency.p50Ms)} / ${displayMs(stats.latency.p95Ms)} / ${displayMs(stats.latency.maxMs)} |`);
    lines.push('', '| Detection | Matched |', '| --- | --- |');
    for (const [field, metric] of Object.entries(s.detections)) lines.push(`| ${field} | ${percent(metric)} |`);
  } else lines.push('Payloads validated locally. No API requests or accuracy measurements.');
  lines.push('', '| File | Category | Status | Bytes / backend | Warning |', '| --- | --- | --- | --- | --- |');
  for (const row of report.results) lines.push(`| ${cell(row.file)} | ${cell(row.category ?? '')} | ${row.ocrStatus} | ${row.byteLength} / ${row.backend} | ${row.exceeds2MB ? 'Image exceeds 2MB' : ''} |`);
  if (!report.dryRun) {
    lines.push('', '## Mismatches and errors', '');
    for (const row of report.results.filter((row) => row.differences.length || row.error || row.ocrStatus === 'mismatch')) {
      lines.push(`- ${cell(row.file)} (${cell(row.category ?? '')}): ${row.ocrStatus}; verified=${row.verified}; falseVerified=${row.falseVerified}; ${displayMs(row.responseTimeMs)}; ${row.error ?? ''}`);
      for (const diff of row.differences) lines.push(`  - ${diff.field}: expected=${cell(JSON.stringify(diff.expected))}, actual=${cell(JSON.stringify(diff.actual))}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export function benchmarkExitCode(report, strict = false) {
  if (report.dryRun) return 0;
  const s = report.summary;
  return s.executionErrorCount || s.falseVerifiedCount || (strict && Object.values(s.targets).some((pass) => !pass)) ? 1 : 0;
}

export const HELP = `Usage: node scripts/verify-ocr-samples.mjs [options]
  --dir <path>           Sample directory (default: tmp/ocr-samples)
  --expected <path>      Expected JSON (default: <dir>/expected.json)
  --model <name>         Gemini model (default: gemini-3.5-flash-lite)
  --timeout-ms <n>       Per-attempt request timeout (default: 12000)
  --retry-503 <0..5>     Retry only HTTP 503 (default: 1); 0 disables retries
  --delay-ms <n>         Wait between samples, integer >=0 (default: 0)
  --max-edge <n>         Maximum long edge (default: 1440), never upscale
  --quality <1..100>     WebP quality (default: 85)
  --no-compress         Send original PNG/JPEG/WebP for debugging
  --env-file <path>     Key fallback (default: packages/public-catalog-api/.dev.vars)
  --out-json <path>     Write UTF-8 JSON report
  --out-md <path>       Write UTF-8 Markdown report
  --dry-run             Validate files, compression and payloads; no key/network
  --strict              Fail if EX/MISS <95%, false verified >0, or mean >3000ms
  --init-template [dir] Create expected.json (default: tmp/ocr-samples)
  --force               Allow replacing the template
  --help                Show this help

Expected format: {"samples":[{"file":"result.png","category":"ac_1p",
"expected":{"exScore":2000,"missCount":0,"pgreat":900,"great":200,
"good":0,"bad":0,"poor":0,"detectedSide":"1P","detectedEnv":"AC",
"playOption":"正規"},"note":"current/cyan panel"}]}
A top-level array is also accepted. exScore and missCount are required integers
>=0 or null; other expected fields are optional. Null values compare strictly.
Use relative image names inside --dir. Backend order: ffmpeg, Python/Pillow,
ImageMagick (local tools only). Auto orientation is applied by each converter.
503 retries use 500ms exponential backoff, capped at 8000ms; 429/4xx, timeouts
and other errors are never retried. Latency includes all attempts, response parse
and retry backoff, excluding image conversion and inter-sample delay.
p50 is the median; p95 uses nearest rank. API errors count as unmatched samples.
Exit: 0 on completion without execution errors/false verifications; --strict
also enforces targets. Invalid arguments, expected data or missing images fail.
Set GEMINI_API_KEY in the environment (preferred) or the env file. Never place
credentials on the command line. Reports contain no raw provider/error bodies.
`;

export function parseArgs(args) {
  const options = { dir: 'tmp/ocr-samples', model: DEFAULT_GEMINI_MODEL, timeoutMs: DEFAULT_OCR_TIMEOUT_MS,
    maxLongEdge: DEFAULT_MAX_LONG_EDGE_PX, quality: DEFAULT_WEBP_QUALITY, retry503: 1, delayMs: 0 };
  const values = { '--dir': 'dir', '--expected': 'expected', '--model': 'model', '--timeout-ms': 'timeoutMs', '--max-edge': 'maxLongEdge', '--quality': 'quality', '--retry-503': 'retry503', '--delay-ms': 'delayMs', '--env-file': 'envFile', '--out-json': 'outJson', '--out-md': 'outMd' };
  const flags = { '--help': 'help', '--dry-run': 'dryRun', '--strict': 'strict', '--no-compress': 'noCompress', '--force': 'force' };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (seen.has(arg)) throw new Error('Duplicate CLI option');
    seen.add(arg);
    if (own(flags, arg)) options[flags[arg]] = true;
    else if (arg === '--init-template') options.initTemplate = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : true;
    else if (own(values, arg)) {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error('CLI option requires a value');
      options[values[arg]] = ['timeoutMs', 'maxLongEdge', 'quality', 'retry503', 'delayMs'].includes(values[arg]) ? Number(value) : value;
    } else throw new Error('Unknown CLI option; see --help');
  }
  for (const key of ['timeoutMs', 'maxLongEdge', 'quality']) if (!Number.isInteger(options[key]) || options[key] < 1 || options[key] > (key === 'quality' ? 100 : 2147483647)) throw new Error('Invalid numeric CLI option');
  if (!isNonnegativeInteger(options.retry503) || options.retry503 > 5 || !isNonnegativeInteger(options.delayMs) || options.delayMs > 2147483647) throw new Error('Invalid numeric CLI option');
  if (options.initTemplate === true) options.initTemplate = options.dir;
  if (!options.model.trim() || (options.force && !options.initTemplate)) throw new Error('Invalid CLI option combination');
  if (options.initTemplate && (options.dryRun || options.outJson || options.outMd || options.expected || options.noCompress || options.strict || options.envFile)) throw new Error('Template creation cannot be combined with benchmark options');
  return options;
}

export async function initTemplate(dir, force = false) {
  await mkdir(dir, { recursive: true });
  const template = { samples: [{ file: 'result.png', category: 'ac_1p', expected: { exScore: 2000, missCount: 0, pgreat: 900, great: 200, good: 0, bad: 0, poor: 0, detectedSide: '1P', detectedEnv: 'AC', playOption: '正規' }, note: 'Replace with independently transcribed current-play values; use null for unreadable numbers' }] };
  try { await writeFile(join(dir, 'expected.json'), `${JSON.stringify(template, null, 2)}\n`, { encoding: 'utf8', flag: force ? 'w' : 'wx' }); }
  catch { throw new Error('Cannot write template; existing expected.json requires --force'); }
}

export async function runBenchmark(options, { fetchImpl = globalThis.fetch, wait = waitMs } = {}) {
  const { retry503 = 1, delayMs = 0 } = options;
  if (!isNonnegativeInteger(retry503) || retry503 > 5 || !isNonnegativeInteger(delayMs) || delayMs > 2147483647) throw new Error('Invalid numeric batch option');
  const dir = resolve(options.dir ?? 'tmp/ocr-samples');
  let text;
  try { text = await readFile(options.expected ?? join(dir, 'expected.json'), 'utf8'); } catch { throw new Error('Expected JSON is missing or unreadable'); }
  const samples = parseExpected(text);
  const outputPaths = [options.outJson, options.outMd].filter(Boolean).map((file) => resolve(file));
  const inputPaths = [resolve(options.expected ?? join(dir, 'expected.json')),
    resolve(options.envFile ?? 'packages/public-catalog-api/.dev.vars'), ...samples.map((sample) => resolve(dir, sample.file))];
  if (new Set(outputPaths).size !== outputPaths.length || outputPaths.some((file) => inputPaths.includes(file))) throw new Error('Report paths must be distinct and must not overwrite inputs');
  // Prepare every file before the first request, so missing files cannot trigger a partial paid run.
  const prepared = [];
  const backend = options.noCompress ? undefined : await detectImageBackend();
  for (const sample of samples) {
    const file = resolve(dir, sample.file);
    if (relative(dir, file).startsWith('..') || isAbsolute(relative(dir, file))) throw new Error('Image path escapes sample directory');
    const image = await prepareImage(file, { ...options, backend });
    buildGeminiRequest(image);
    prepared.push({ sample, image });
  }
  const apiKey = options.dryRun ? undefined : await loadApiKey(options);
  const results = [];
  for (const { sample, image } of prepared) {
    if (!options.dryRun && results.length > 0 && delayMs > 0) await wait(delayMs);
    const result = options.dryRun ? { ocrStatus: 'dry_run' } : await callGemini(image, { ...options, apiKey, fetchImpl, wait });
    results.push({ ...sample, byteLength: image.byteLength, exceeds2MB: image.exceeds2MB, backend: image.backend, ...result });
  }
  // Defense in depth: scrub even user-supplied sample metadata and model names.
  const scrub = (value) => {
    if (typeof value === 'string') return apiKey ? value.replaceAll(apiKey, '[REDACTED]') : value;
    if (Array.isArray(value)) return value.map(scrub);
    if (object(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [scrub(key), scrub(item)]));
    return value;
  };
  return scrub(createReport(results, options));
}

export async function main(args = process.argv.slice(2)) {
  try {
    const options = parseArgs(args);
    if (options.help) { console.log(HELP); return 0; }
    if (options.initTemplate) { await initTemplate(options.initTemplate, options.force); console.log('Created expected.json; replace example values and add the image before running.'); return 0; }
    const report = await runBenchmark(options);
    const markdown = renderMarkdown(report);
    if (options.outJson) await writeFile(options.outJson, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    if (options.outMd) await writeFile(options.outMd, markdown, 'utf8');
    console.log(markdown);
    return benchmarkExitCode(report, options.strict);
  } catch (error) {
    // Only internally authored errors are emitted; filesystem paths and tool stderr can contain secrets.
    const safe = /^(Expected file|Invalid sample|GEMINI_API_KEY|No WebP converter|Sample image|Unsupported image|Image conversion|Invalid inline|Duplicate CLI|CLI option|Unknown CLI|Invalid numeric|Invalid CLI|Template creation|Cannot write template|Expected JSON|Report paths|Image path)/;
    console.error(safe.test(error?.message) ? error.message : 'OCR verification failed; check local files, options and output paths');
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
