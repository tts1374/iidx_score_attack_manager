import { describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '@iidx/shared';
import { ScoreDraftStore, type SavedScoreDraft } from './score-draft';

function fixture(mimeType: 'image/webp' | 'image/jpeg' = 'image/webp') {
  const files = new Map<string, Uint8Array>();
  const evidenceBytes = new Uint8Array([1, 2, 3]);
  const imageBytes = new Uint8Array([82, 73, 70, 70, 255, 0]);
  const evidence = { sha256: sha256Hex(evidenceBytes), updateSeq: 1, fileDeleted: false };
  files.set('image.jpg', evidenceBytes);
  const appDb = { getEvidenceRelativePath: vi.fn(async () => 'image.jpg'), getEvidenceRecord: vi.fn(async () => evidence) };
  const opfs = {
    fileExists: vi.fn(async (path: string) => files.has(path)),
    readFile: vi.fn(async (path: string) => files.get(path)!),
    deleteFile: vi.fn(async (path: string) => { files.delete(path); }),
    writeFileAtomic: vi.fn(async (path: string, bytes: Uint8Array, options: { validate: (bytes: Uint8Array) => Promise<void> }) => {
      await options.validate(bytes);
      files.set(path, bytes.slice());
    }),
  };
  const store = new ScoreDraftStore(appDb as never, opfs);
  const saved: SavedScoreDraft = { bytes: imageBytes, image: new Blob([imageBytes], { type: mimeType }), draft: {
    version: 1, verificationTier: 'auto_approved', revision: 'first', remoteTournamentId: 'remote', evidenceSha256: evidence.sha256, evidenceUpdateSeq: 1,
    imageSha256: sha256Hex(imageBytes), mimeType, submissionStatus: null,
    payload: { djName: 'PLAYER', exScore: 180, missCount: 1, ocrStatus: 'verified', isManualEdited: false, ocrToken: 'signed' },
  } };
  return { store, files, saved, evidence, opfs, appDb, load: () => store.load('local', 1, 'remote'), save: () => store.save('local', 1, saved) };
}

describe('ScoreDraftStore atomic image and payload binding', () => {
  it('roundtrips image-only records without score or judge defaults', async () => {
    const f = fixture();
    f.saved.draft.verificationTier = 'needs_review_manual_input';
    f.saved.draft.payload = { djName: 'PLAYER', exScore: null, missCount: null, ocrExScore: null, ocrMissCount: null, pgreat: null, great: null, bad: null, poor: null, isManualEdited: false, ocrStatus: 'failed' };
    await f.save();
    const read = (await f.load())!;
    expect(read.draft.payload.exScore).toBeNull();
    expect(read.draft.payload.pgreat).toBeNull();
    expect(read.draft.payload.ocrToken).toBeUndefined();
    expect(read.bytes).toEqual(f.saved.bytes);
  });
  it('conservatively converts an unverified legacy draft to image only', async () => {
    const f = fixture();
    delete f.saved.draft.verificationTier;
    delete f.saved.draft.payload.ocrToken;
    f.saved.draft.payload.ocrStatus = 'mismatch';
    await f.save();
    expect((await f.load())!.draft.payload.exScore).toBeNull();
    expect((await f.load())!.draft.verificationTier).toBe('needs_review_manual_input');
  });
  it.each([
    ['', false], ['P'.repeat(13), false], ['🎧'.repeat(12), true], ['🎧'.repeat(13), false],
  ] as const)('validates DJ NAME by Unicode code point (%s)', async (djName, valid) => {
    const f = fixture();
    f.saved.draft.payload.djName = djName;
    if (valid) {
      await f.save();
      expect((await f.load())!.draft.payload.djName).toBe(djName);
    } else await expect(f.save()).rejects.toThrow('Invalid draft');
  });
  it.each(['image/webp', 'image/jpeg'] as const)('roundtrips exact bytes, metadata and independent online status for %s', async mime => {
    const f = fixture(mime);
    await f.save();
    const reopened = new ScoreDraftStore(f.appDb as never, f.opfs);
    const read = (await reopened.load('local', 1, 'remote'))!;
    expect(read.bytes).toEqual(f.saved.bytes);
    expect(read.image.type).toBe(mime);
    expect(read.draft).toEqual(f.saved.draft);
    await reopened.save('local', 1, { ...read, draft: { ...read.draft, submissionStatus: 'needs_review' } });
    expect((await f.load())!.draft.submissionStatus).toBe('needs_review');
    expect(f.evidence).not.toHaveProperty('needsSend');
  });

  it.each(['deleted', 'hash', 'sequence', 'torn_replacement', 'missing_image', 'wrong_tournament'] as const)(
    'discards stale evidence/token binding on %s', async state => {
      const f = fixture();
      await f.save();
      if (state === 'deleted') f.evidence.fileDeleted = true;
      if (state === 'hash') f.evidence.sha256 = 'different';
      if (state === 'sequence') f.evidence.updateSeq = 2;
      if (state === 'torn_replacement') f.files.set('image.jpg', new Uint8Array([8, 9]));
      if (state === 'missing_image') f.files.delete('image.jpg');
      const loaded = state === 'wrong_tournament' ? await f.store.load('local', 1, 'different') : await f.load();
      expect(loaded).toBeNull();
      expect(f.files.has('image.jpg.submission')).toBe(false);
    },
  );

  it.each(['header', 'image', 'truncated'] as const)('rejects corrupt %s instead of forwarding a signed reading', async part => {
    const f = fixture();
    await f.save();
    const bytes = f.files.get('image.jpg.submission')!;
    if (part === 'header') bytes[4] = 255;
    if (part === 'image') bytes[bytes.length - 1] = 9;
    if (part === 'truncated') f.files.set('image.jpg.submission', new Uint8Array([0, 1]));
    expect(await f.load()).toBeNull();
    expect(f.files.has('image.jpg.submission')).toBe(false);
  });

  it('rejects an unconfirmed write and a stale save, while surfacing unreadable storage', async () => {
    const f = fixture();
    f.opfs.writeFileAtomic.mockResolvedValueOnce(undefined);
    await expect(f.save()).rejects.toThrow('not confirmed');
    expect(await f.load()).toBeNull();
    await f.save();
    f.opfs.readFile.mockRejectedValueOnce(new Error('storage offline'));
    await expect(f.load()).rejects.toThrow('storage offline');
    f.evidence.updateSeq = 2;
    await expect(f.save()).rejects.toThrow('Evidence changed');
  });

  it('keeps the previous atomic document on quota failure without declaring a new revision saved', async () => {
    const f = fixture();
    await f.save();
    f.opfs.writeFileAtomic.mockRejectedValueOnce(new DOMException('full', 'QuotaExceededError'));
    await expect(f.store.save('local', 1, { ...f.saved, draft: { ...f.saved.draft, revision: 'second' } })).rejects.toThrow('full');
    expect((await f.load())!.draft.revision).toBe('first');
  });
});
