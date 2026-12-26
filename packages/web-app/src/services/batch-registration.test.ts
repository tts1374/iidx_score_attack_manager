import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '@iidx/shared';
import type { ScoreAttackOcrResponse } from '@iidx/shared';
import type { TournamentDetailChart, TournamentDetailItem } from '@iidx/db';
import { reencodeImageToWebp } from '../utils/image';
import { BatchReadPacer, BatchRegistration, BATCH_READ_COOLDOWN_MS, BATCH_READ_INTERVAL_MS } from './batch-registration';
import { ScoreAttackClientError } from './score-attack-client';
import { ScoreDraftStore } from './score-draft';

vi.mock('../utils/image', async importOriginal => {
  const actual = await importOriginal<typeof import('../utils/image')>();
  const encode = async (image: Blob, mimeType: string) => {
    const bytes = new Uint8Array([image.size]);
    return { bytes, blob: new Blob([bytes], { type: mimeType }), width: 10, height: 10, mimeType };
  };
  return {
    ...actual,
    reencodeImageToJpeg: vi.fn((image: Blob) => encode(image, 'image/jpeg')),
    reencodeImageToWebp: vi.fn((image: Blob) => encode(image, 'image/webp')),
    loadImageBitmapFromBytes: vi.fn(async () => ({ close() {} })),
  };
});

const verified = {
  ocrStatus: 'verified', verified: true, ocrToken: 'reading-for-this-image',
  extracted: {
    exScore: 180, missCount: 2, judge: { pgreat: 90, great: 0, good: 8, bad: 1, poor: 1 },
    detectedSide: '1P', detectedEnv: 'AC', playOption: 'MIRROR', confidence: 'high',
  },
  checks: { withinNotesLimit: true, exScoreFormulaMatch: true, missCountFormulaMatch: true },
} satisfies ScoreAttackOcrResponse;

const limited = {
  ocrStatus: 'rate_limited', verified: false, fallbackToManual: true,
  error: { code: 'OCR_RATE_LIMITED', message: 'busy' },
} satisfies ScoreAttackOcrResponse;

const players = { djName: 'PLAYER', playEnv: 'AC' } as const;
const detail = {
  tournamentUuid: 'local', remoteTournamentId: 'remote',
  charts: [1, 2, 3, 4].map((chartId): TournamentDetailChart => ({
    chartId, remoteSongId: 'song-' + chartId, title: 'Song ' + chartId, playStyle: 'SP', difficulty: 'ANOTHER', level: '12',
    notes: 100, ruleType: 'ex_score', resolveIssue: null, submitted: false, updateSeq: 0, needsSend: false, fileDeleted: false,
  })),
} as TournamentDetailItem;

function fixture() {
  const files = new Map<string, Uint8Array>();
  const records = new Map<number, { updateSeq: number; fileDeleted: boolean; sha256: string }>();
  const path = (chartId: number) => 'evidences/local/' + chartId + '.jpg';
  const appDb = {
    getPlayerProfile: vi.fn(async () => ({ djName: 'PLAYER', defaultPlayEnv: 'AC' as const })),
    getOrCreateBrowserId: vi.fn(async () => 'browser'),
    getEvidenceRecord: vi.fn(async (_uuid: string, chartId: number) => records.get(chartId) ?? null),
    getEvidenceRelativePath: vi.fn(async (_uuid: string, chartId: number) => path(chartId)),
    upsertEvidenceMetadata: vi.fn(async ({ chartId, sha256 }: { chartId: number; sha256: string }) => {
      const updateSeq = (records.get(chartId)?.updateSeq ?? 0) + 1;
      files.delete(path(chartId) + '.submission');
      records.set(chartId, { sha256, updateSeq, fileDeleted: false });
      return { updated: true, updateSeq, fileName: path(chartId) };
    }),
  };
  const opfs = {
    fileExists: vi.fn(async (file: string) => files.has(file)),
    readFile: vi.fn(async (file: string) => {
      const bytes = files.get(file);
      if (!bytes) throw new Error('missing');
      return bytes.slice();
    }),
    writeFileAtomic: vi.fn(async (file: string, bytes: Uint8Array, options?: { validate?: (bytes: Uint8Array) => Promise<void> }) => {
      await options?.validate?.(bytes);
      files.set(file, bytes.slice());
    }),
    deleteFile: vi.fn(async (file: string) => { files.delete(file); }),
  };
  const scoreAttackClient = {
    isAvailable: vi.fn(() => true),
    requestOcr: vi.fn(async (_browser: string, _request: { image: Blob; songId?: string }) => verified as ScoreAttackOcrResponse),
  };
  const pacer = new BatchReadPacer();
  const create = () => new BatchRegistration({ appDb, opfs, scoreAttackClient } as never, detail, pacer);
  const store = new ScoreDraftStore(appDb as never, opfs);
  return { appDb, opfs, scoreAttackClient, create, files, path, records, store };
}

function photo(size: number) {
  return new File(['x'.repeat(size)], 'result.png', { type: 'image/png' });
}

function snapshot(batch: BatchRegistration, chartId: number) {
  return batch.getSnapshot().charts.find(slot => slot.chart.chartId === chartId)!;
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const pace = () => vi.advanceTimersByTimeAsync(BATCH_READ_INTERVAL_MS);

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('batch registration', () => {
  it('saves other pictures during a request, keeps FIFO order and spaces request starts', async () => {
    const f = fixture();
    let resolveFirst!: (value: ScoreAttackOcrResponse) => void;
    f.scoreAttackClient.requestOcr.mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; }));
    const batch = f.create();
    await batch.open();
    await batch.pick(1, photo(10));
    await flush();
    await Promise.all([batch.pick(2, photo(20)), batch.pick(3, photo(30))]);
    expect(batch.getSnapshot().charts.map(slot => slot.status)).toEqual(['reading', 'queued', 'queued', 'empty']);
    expect(f.records.size).toBe(3);
    expect(f.scoreAttackClient.requestOcr).toHaveBeenCalledTimes(1);
    resolveFirst(verified);
    await vi.advanceTimersByTimeAsync(BATCH_READ_INTERVAL_MS - 1);
    expect(f.scoreAttackClient.requestOcr).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.scoreAttackClient.requestOcr).toHaveBeenCalledTimes(2);
    await pace();
    expect(f.scoreAttackClient.requestOcr.mock.calls.map(([, input]) => input.songId)).toEqual(['song-1', 'song-2', 'song-3']);
    expect(batch.getSnapshot().charts.map(slot => slot.status)).toEqual(['complete', 'complete', 'complete', 'empty']);
  });

  it('discards results after cancellation and reads only the latest selected images', async () => {
    const f = fixture();
    let oldResult!: (value: ScoreAttackOcrResponse) => void;
    f.scoreAttackClient.requestOcr.mockReturnValueOnce(new Promise(resolve => { oldResult = resolve; }));
    const batch = f.create();
    await batch.open();
    await batch.pick(1, photo(10));
    await batch.pick(2, photo(20));
    await batch.pick(2, photo(21));
    await batch.pick(3, photo(30));
    batch.cancel(3);
    batch.cancel(1);
    oldResult(verified);
    await pace();
    expect(f.scoreAttackClient.requestOcr.mock.calls.map(([, input]) => input.songId)).toEqual(['song-1', 'song-2']);
    expect(snapshot(batch, 1).status).toBe('paused');
    expect(snapshot(batch, 3).status).toBe('paused');
    expect(f.files.has(f.path(1) + '.submission')).toBe(false);
    expect((await f.store.load('local', 2, 'remote', true))!.bytes).toEqual(new Uint8Array([21]));
    expect(f.records.get(2)?.updateSeq).toBe(2);
  });

  it('restores completed reads and resumes only unfinished images after leaving', async () => {
    const f = fixture();
    const first = f.create();
    await first.open();
    await first.pick(1, photo(10));
    await flush();
    await first.pick(2, photo(20));
    await first.pick(3, photo(30));
    await first.leave();
    expect(await f.store.load('local', 1, 'remote')).toBeNull();
    const reopened = f.create();
    await reopened.open();
    expect(reopened.getSnapshot().charts.map(slot => slot.status)).toEqual(['complete', 'paused', 'paused', 'empty']);
    reopened.resume([2, 3]);
    await pace();
    await pace();
    expect(f.scoreAttackClient.requestOcr.mock.calls.map(([, input]) => input.songId)).toEqual(['song-1', 'song-2', 'song-3']);
    expect(reopened.getSnapshot().charts.map(slot => slot.status)).toEqual(['complete', 'complete', 'complete', 'empty']);
    expect(reencodeImageToWebp).toHaveBeenCalledTimes(5);

    await reopened.pick(1, photo(11));
    await reopened.leave();
    const afterReplacement = f.create();
    await afterReplacement.open();
    expect(snapshot(afterReplacement, 1).status).toBe('paused');
    expect(snapshot(afterReplacement, 2).status).toBe('complete');
    expect(f.records.get(1)?.updateSeq).toBe(2);
  });

  it('waits on a 429, retries once, and permits an image-only draft following a second limit', async () => {
    const f = fixture();
    f.scoreAttackClient.requestOcr.mockResolvedValueOnce(limited).mockRejectedValueOnce(new ScoreAttackClientError('api', 'busy', 'OCR_RATE_LIMITED', 429));
    const batch = f.create();
    await batch.open();
    await batch.pick(1, photo(10));
    await flush();
    expect(snapshot(batch, 1)).toMatchObject({ status: 'waiting', retryAt: Date.now() + BATCH_READ_COOLDOWN_MS });
    await batch.pick(2, photo(20));
    await vi.advanceTimersByTimeAsync(BATCH_READ_COOLDOWN_MS - 1);
    expect(f.scoreAttackClient.requestOcr).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.scoreAttackClient.requestOcr).toHaveBeenCalledTimes(2);
    expect(snapshot(batch, 1)).toMatchObject({ status: 'waiting', retryAt: undefined });
    await batch.imageOnly(1);
    expect(await batch.save(players, {})).toEqual({ count: 1, failed: 0 });
    const saved = await f.store.load('local', 1, 'remote');
    expect(saved?.draft).toMatchObject({
      verificationTier: 'needs_review_manual_input', verificationReason: 'busy', submissionStatus: null,
      payload: { exScore: null, ocrStatus: 'rate_limited', djName: 'PLAYER' },
    });
    expect(saved?.draft.payload.ocrToken).toBeUndefined();
    expect(await f.store.load('local', 2, 'remote')).toBeNull();
  });

  it('allows manual retry during the cooldown while still enforcing request spacing', async () => {
    const f = fixture();
    f.scoreAttackClient.requestOcr.mockResolvedValueOnce(limited);
    const batch = f.create();
    await batch.open();
    await batch.pick(1, photo(10));
    await flush();
    batch.retryNow(1);
    await vi.advanceTimersByTimeAsync(BATCH_READ_INTERVAL_MS - 1);
    expect(f.scoreAttackClient.requestOcr).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.scoreAttackClient.requestOcr).toHaveBeenCalledTimes(2);
    expect(snapshot(batch, 1).status).toBe('complete');
  });

  it('saves only finished charts using the original exact upload bytes and matchable evidence metadata', async () => {
    const f = fixture();
    const batch = f.create();
    await batch.open();
    await batch.pick(1, photo(10));
    await flush();
    await batch.pick(2, photo(20));
    expect(await batch.save({ djName: ' Player ', playEnv: 'INF' }, { 1: { playEnv: 'AC', playOption: 'RANDOM' } }))
      .toEqual({ count: 1, failed: 0 });
    const saved = await f.store.load('local', 1, 'remote');
    expect(saved?.draft).toMatchObject({
      version: 1, batchStatus: 'saved', evidenceUpdateSeq: 1, evidenceSha256: sha256Hex(f.files.get(f.path(1))!),
      imageSha256: sha256Hex(new Uint8Array([10])), verificationTier: 'auto_approved', submissionStatus: null,
      payload: { djName: 'Player', playEnv: 'AC', playOption: 'RANDOM', exScore: 180, ocrToken: verified.ocrToken },
    });
    expect(saved?.bytes).toEqual(new Uint8Array([10]));
    expect(await f.store.load('local', 2, 'remote')).toBeNull();
  });

  it('preserves the old confirmed draft if a replacement fails while writing metadata', async () => {
    const f = fixture();
    const batch = f.create();
    await batch.open();
    await batch.pick(1, photo(10));
    await flush();
    await batch.save(players, {});
    const previous = await f.store.load('local', 1, 'remote');
    f.appDb.upsertEvidenceMetadata.mockImplementationOnce(async () => {
      f.files.delete(f.path(1) + '.submission');
      throw new Error('metadata write failed');
    });
    await batch.pick(1, photo(11));
    expect(await f.store.load('local', 1, 'remote')).toEqual(previous);
    expect(snapshot(batch, 1)).toMatchObject({ status: 'complete', error: 'submit_evidence.error.save_failed' });
    expect(f.scoreAttackClient.requestOcr).toHaveBeenCalledTimes(1);
  });
});
