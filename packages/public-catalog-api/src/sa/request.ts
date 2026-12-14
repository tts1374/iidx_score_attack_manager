import type { ScoreAttackApiError } from '@iidx/shared';
import type { PublicCatalogEnv } from '../env.js';

export class ScoreAttackRequestError extends Error {
  constructor(readonly status: number, readonly code: ScoreAttackApiError['code'], message: string,
    readonly details?: ScoreAttackApiError['details']) { super(message); }
}

export function invalid(message: string): never {
  throw new ScoreAttackRequestError(400, 'VALIDATION_ERROR', message);
}

export function inputObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid('payload must be an object');
  return value as Record<string, unknown>;
}

export function nonnegative(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid(`${field} must be a nonnegative integer`);
  return value;
}

/** Submission/image configuration intentionally has no Gemini dependency. */
export function evidenceConfig(env: PublicCatalogEnv): { bucket: R2Bucket; secret: string } {
  const secret = env.OCR_SIGNING_SECRET?.trim();
  if (!env.EVIDENCE_BUCKET || !secret) throw new Error('Evidence configuration unavailable');
  return { bucket: env.EVIDENCE_BUCKET, secret };
}

export async function readSubmissionForm(request: Request): Promise<{ payload: unknown; bytes: Uint8Array<ArrayBuffer>; contentType: string; ext: 'webp' | 'jpg' }> {
  const contentType = request.headers.get('Content-Type') ?? '';
  if (contentType.split(';')[0]?.trim().toLowerCase() !== 'multipart/form-data') {
    throw new ScoreAttackRequestError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use multipart/form-data.');
  }
  const maxImage = 2 * 1024 * 1024;
  const maxBody = maxImage + 64 * 1024;
  const length = request.headers.get('Content-Length');
  if (length !== null && !/^\d+$/.test(length)) throw new ScoreAttackRequestError(400, 'BAD_REQUEST', 'Invalid Content-Length.');
  if (length !== null && BigInt(length) > BigInt(maxBody)) throw new ScoreAttackRequestError(413, 'PAYLOAD_TOO_LARGE', 'Form too large.');
  const reader = request.body?.getReader();
  if (!reader) throw new ScoreAttackRequestError(400, 'BAD_REQUEST', 'An image form is required.');
  const chunks: ArrayBuffer[] = [];
  let total = 0;
  let form: FormData;
  try {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBody) {
          void reader.cancel().catch(() => undefined);
          throw new ScoreAttackRequestError(413, 'PAYLOAD_TOO_LARGE', 'Form too large.');
        }
        chunks.push(new Uint8Array(value).buffer);
      }
    } finally { reader.releaseLock(); }
    form = await new Response(new Blob(chunks), { headers: { 'Content-Type': contentType } }).formData();
  } catch (error) {
    if (error instanceof ScoreAttackRequestError) throw error;
    throw new ScoreAttackRequestError(400, 'BAD_REQUEST', 'Invalid multipart form.');
  }
  const image = form.get('image');
  if (!(image instanceof Blob) || image.size === 0 || form.getAll('image').length !== 1) {
    throw new ScoreAttackRequestError(400, 'BAD_REQUEST', 'A nonempty image is required.');
  }
  if (image.size > maxImage) throw new ScoreAttackRequestError(413, 'PAYLOAD_TOO_LARGE', 'Image exceeds 2 MiB.');
  const bytes = new Uint8Array(await image.arrayBuffer());
  const webp = bytes.length >= 12 && new TextDecoder().decode(bytes.subarray(0, 4)) === 'RIFF'
    && new TextDecoder().decode(bytes.subarray(8, 12)) === 'WEBP';
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!((webp && image.type === 'image/webp') || (jpeg && image.type === 'image/jpeg'))) {
    throw new ScoreAttackRequestError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Only WebP and JPEG images are supported.');
  }
  const raw = form.get('payload');
  if (typeof raw !== 'string' || form.getAll('payload').length !== 1) invalid('A JSON payload is required.');
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { invalid('payload must be valid JSON'); }
  return { payload, bytes, contentType: image.type, ext: webp ? 'webp' : 'jpg' };
}
