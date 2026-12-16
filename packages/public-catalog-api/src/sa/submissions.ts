import {
  calculateAaaDiff, calculateMaxDiff, validateSubmissionBounds,
  type ScoreAttackSong, type ScoreAttackSubmissionPayload, type ScoreAttackSubmissionResponse,
  type ScoreAttackSubmissionReviewRequest,
} from '@iidx/shared';
import type { PublicCatalogEnv } from '../env.js';
import { sha256Hex, verifyOcrToken } from './ocr.js';
import { evidenceConfig, inputObject, invalid, nonnegative, readSubmissionForm, ScoreAttackRequestError } from './request.js';
import { toSubmission, verifyAdminToken, type ScoreAttackRepository, type StoredScoreAttackTournament, type StoredSubmission } from './repository.js';

function submissionInput(value: unknown): ScoreAttackSubmissionPayload {
  const p = inputObject(value);
  const keys = ['songId', 'djName', 'playEnv', 'playOption', 'exScore', 'missCount', 'pgreat', 'great', 'bad', 'poor', 'ocrExScore', 'ocrMissCount', 'isManualEdited', 'ocrStatus', 'ocrToken'];
  if (Object.keys(p).some((key) => !keys.includes(key))) invalid('Unknown submission field');
  if (typeof p.songId !== 'string' || !p.songId) invalid('songId is required');
  if (typeof p.djName !== 'string' || Array.from(p.djName.trim()).length < 1 || Array.from(p.djName.trim()).length > 12) invalid('djName must contain 1 to 12 characters');
  if (p.playEnv != null && p.playEnv !== 'AC' && p.playEnv !== 'INF') invalid('Invalid playEnv');
  if (p.playOption != null && !['正規', 'MIRROR', 'RANDOM', 'R-RANDOM', 'S-RANDOM', 'FLIP', 'UNKNOWN'].includes(p.playOption as string)) invalid('Invalid playOption');
  if (p.exScore !== null) nonnegative(p.exScore, 'exScore');
  if (p.exScore === null && p.ocrStatus === 'verified') invalid('An unconfirmed score cannot be verified');
  for (const key of ['missCount', 'pgreat', 'great', 'bad', 'poor', 'ocrExScore', 'ocrMissCount']) {
    if (p[key] != null) nonnegative(p[key], key);
  }
  if (typeof p.isManualEdited !== 'boolean') invalid('isManualEdited must be boolean');
  if (typeof p.ocrStatus !== 'string' || !['verified', 'mismatch', 'failed', 'rate_limited', 'manual'].includes(p.ocrStatus)) invalid('Invalid ocrStatus');
  if (p.ocrToken !== undefined && typeof p.ocrToken !== 'string') invalid('ocrToken must be a string');
  return { ...p, djName: p.djName.trim() } as unknown as ScoreAttackSubmissionPayload;
}

function checkBounds(exScore: number, missCount: number | null, song: ScoreAttackSong): void {
  const bounds = validateSubmissionBounds({ exScore, missCount, notes: song.notes ?? null });
  if (!bounds.ok) throw new ScoreAttackRequestError(400, bounds.error.code, bounds.error.message, bounds.error.details);
  if (song.ruleType === 'miss_count' && missCount === null) invalid('missCount is required for this song');
}

function signed(value: number): string { return value === 0 ? '±0' : value > 0 ? `+${value}` : String(value); }

export async function submitScore(
  request: Request, env: PublicCatalogEnv, repository: ScoreAttackRepository,
  tournament: StoredScoreAttackTournament, now: Date, randomUUID: () => string, ctx?: ExecutionContext,
): Promise<{ status: number; body: ScoreAttackSubmissionResponse }> {
  const browserId = request.headers.get('X-Browser-Id') ?? '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(browserId)) {
    throw new ScoreAttackRequestError(400, 'BAD_REQUEST', 'A valid X-Browser-Id is required.');
  }
  if (!tournament.record.isAcceptingSubmissions) throw new ScoreAttackRequestError(403, 'FORBIDDEN', 'Submissions are closed.');
  const { payload, bytes, contentType, ext } = await readSubmissionForm(request);
  const p = submissionInput(payload);
  const song = tournament.songs.find((song) => song.id === p.songId);
  if (!song) throw new ScoreAttackRequestError(404, 'NOT_FOUND', 'Song not found in tournament.');
  const missCount = p.missCount ?? null;
  if (p.exScore !== null) checkBounds(p.exScore, missCount, song);
  else if (missCount !== null || p.ocrExScore != null || p.ocrMissCount != null || p.pgreat != null || p.great != null || p.bad != null || p.poor != null) invalid('Image-only submissions must have empty scores');
  const { bucket, secret } = evidenceConfig(env);
  const imageSha256 = await sha256Hex(bytes);
  const ocrVerified = p.exScore !== null && !p.isManualEdited && p.ocrStatus === 'verified' && typeof p.ocrToken === 'string'
    && (await verifyOcrToken(p.ocrToken, { imageSha256, exScore: p.exScore, missCount }, secret, { nowMs: now.getTime() })).ok;
  // Never overwrite another in-flight upload (or delete its evidence on D1 rollback).
  // Retain the timestamp key format, advancing by 1 ms on a conditional-put collision.
  let imageKey = '';
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = `submissions/${tournament.record.id}/${song.id}/${browserId}_${now.getTime() + attempt}.${ext}`;
    const saved = await bucket.put(candidate, bytes, {
      httpMetadata: { contentType }, onlyIf: new Headers({ 'If-None-Match': '*' }),
    });
    if (saved) { imageKey = candidate; break; }
  }
  if (!imageKey) throw new Error('Unable to allocate evidence key');
  const timestamp = now.toISOString();
  const record: StoredSubmission = {
    id: randomUUID(), tournamentId: tournament.record.id, songId: song.id, browserId,
    djName: p.djName, playEnv: p.playEnv ?? null, playOption: p.playOption ?? null,
    exScore: p.exScore, missCount, pgreat: p.pgreat ?? null, great: p.great ?? null,
    bad: p.bad ?? null, poor: p.poor ?? null, ocrExScore: p.ocrExScore ?? null, ocrMissCount: p.ocrMissCount ?? null,
    ocrVerified, isManualEdited: p.isManualEdited, ocrStatus: p.ocrStatus,
    status: ocrVerified ? 'approved' : 'needs_review', reviewNote: null, reviewedAt: null,
    imageKey, imageSha256, submittedAt: timestamp, updatedAt: timestamp,
  };
  let result;
  try { result = await repository.upsertSubmission(record); }
  catch (error) { await bucket.delete(imageKey).catch(() => undefined); throw error; }
  if (result.previousImageKey && result.previousImageKey !== imageKey) {
    const deletion = bucket.delete(result.previousImageKey).catch(() => undefined);
    if (ctx?.waitUntil) ctx.waitUntil(deletion);
    else void deletion;
  }
  const s = toSubmission(result.submission);
  const maxDiff = s.exScore === null ? null : calculateMaxDiff(s.exScore, song.notes);
  const aaaDiff = s.exScore === null ? null : calculateAaaDiff(s.exScore, song.notes);
  const diffShort = { BEGINNER: 'B', NORMAL: 'N', HYPER: 'H', ANOTHER: 'A', LEGGENDARIA: 'L' }[song.difficulty];
  return {
    status: result.isUpdated ? 200 : 201,
    body: {
      submission: { id: s.id, tournamentId: s.tournamentId, songId: s.songId, djName: s.djName,
        playEnv: s.playEnv, playOption: s.playOption, exScore: s.exScore, missCount: s.missCount,
        status: s.status, ocrVerified: s.ocrVerified, imageUrl: s.imageUrl, updatedAt: s.updatedAt, isUpdated: result.isUpdated },
      sharePayload: { hashtag: tournament.record.hashtag,
        songTitle: `${song.title} (${song.playStyle}${diffShort} ☆${song.level})`,
        scoreText: s.exScore === null ? '要検証（主催者確認待ち）' : song.ruleType === 'miss_count' ? `MISS COUNT ${s.missCount} / EX SCORE ${s.exScore}`
          : `EX SCORE ${s.exScore}${maxDiff === null || aaaDiff === null ? '' : ` (MAX${signed(maxDiff)} / AAA${signed(aaaDiff)})`}`,
        resultUrl: `/tournaments/${tournament.record.id}/results` },
    },
  };
}

export function reviewInput(value: unknown, previous: StoredSubmission, song: ScoreAttackSong): ScoreAttackSubmissionReviewRequest {
  const p = inputObject(value);
  if (Object.keys(p).some((key) => !['status', 'exScore', 'missCount', 'reviewNote'].includes(key))) invalid('Unknown review field');
  if (p.status !== 'approved' && p.status !== 'rejected') invalid('status must be approved or rejected');
  if (p.exScore !== undefined) nonnegative(p.exScore, 'exScore');
  if (p.missCount != null) nonnegative(p.missCount, 'missCount');
  if (p.reviewNote !== undefined && (typeof p.reviewNote !== 'string' || Array.from(p.reviewNote).length > 200)) invalid('reviewNote exceeds 200 characters');
  const exScore = p.exScore === undefined ? previous.exScore : p.exScore as number;
  const missCount = p.missCount === undefined ? previous.missCount : p.missCount as number | null;
  if (p.status === 'approved' && exScore === null) invalid('A score is required for approval');
  if (exScore !== null) checkBounds(exScore, missCount, song);
  return p as unknown as ScoreAttackSubmissionReviewRequest;
}

export async function getEvidence(request: Request, env: PublicCatalogEnv, repository: ScoreAttackRepository, path: string): Promise<Response> {
  let key: string;
  try { key = decodeURIComponent(path.slice('/api/sa/images/'.length)); }
  catch { throw new ScoreAttackRequestError(403, 'FORBIDDEN', 'Invalid image path.'); }
  const parts = key.split('/');
  if (parts.length !== 4 || parts[0] !== 'submissions' || parts.some((p) => !/^[A-Za-z0-9_.-]+$/.test(p) || p.includes('..'))) {
    throw new ScoreAttackRequestError(403, 'FORBIDDEN', 'Invalid image path.');
  }
  const token = request.headers.get('X-Admin-Token');
  const stored = await repository.getTournamentById(parts[1]!);
  if (!token?.trim() || !stored || !await verifyAdminToken(token, stored.record.adminTokenHash)) {
    throw new ScoreAttackRequestError(403, 'FORBIDDEN', 'Image access denied.');
  }
  const { bucket } = evidenceConfig(env);
  const object = await bucket.get(key);
  if (!object) throw new ScoreAttackRequestError(404, 'IMAGE_EXPIRED', 'This evidence image is no longer available.');
  return new Response(object.body, { headers: { 'Content-Type': object.httpMetadata?.contentType ?? 'image/webp' } });
}
