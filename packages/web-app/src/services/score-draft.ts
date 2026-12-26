import { sha256Hex, validateSubmissionBounds } from '@iidx/shared';
import type { ScoreAttackSubmissionPayload, ScoreAttackSubmissionStatus, ScoreAttackVerificationTier } from '@iidx/shared';
import type { AppDatabase, OpfsStorage } from '@iidx/db';
import { toSafeArrayBuffer } from '../utils/image';

export interface ScoreDraft {
  version: 1;
  // A completed batch reading is recoverable in this same file before it is ready to submit.
  batchStatus?: 'reading_complete' | 'saved';
  verificationTier?: ScoreAttackVerificationTier;
  verificationReason?: string;
  revision: string;
  remoteTournamentId: string;
  evidenceSha256: string;
  evidenceUpdateSeq: number;
  imageSha256: string;
  mimeType: 'image/webp' | 'image/jpeg';
  payload: Omit<ScoreAttackSubmissionPayload, 'songId'>;
  submissionStatus: ScoreAttackSubmissionStatus | null;
}

export interface SavedScoreDraft {
  draft: ScoreDraft;
  bytes: Uint8Array;
  image: Blob;
}

type DraftDatabase = Pick<AppDatabase, 'getEvidenceRecord' | 'getEvidenceRelativePath'>;
type DraftStorage = Pick<OpfsStorage, 'readFile' | 'writeFileAtomic' | 'deleteFile' | 'fileExists'>;

function isDraft(value: unknown): value is ScoreDraft {
  if (typeof value !== 'object' || value === null) return false;
  const d = value as ScoreDraft;
  const p = d.payload;
  return d.version === 1 && typeof d.revision === 'string' && typeof d.remoteTournamentId === 'string'
    && typeof d.evidenceSha256 === 'string' && Number.isSafeInteger(d.evidenceUpdateSeq)
    && typeof d.imageSha256 === 'string' && ['image/webp', 'image/jpeg'].includes(d.mimeType)
    && [null, 'approved', 'needs_review', 'rejected'].includes(d.submissionStatus)
    && !!p && typeof p.djName === 'string' && (d.batchStatus === 'reading_complete' ? p.djName === '' && d.submissionStatus === null
      : (d.batchStatus === undefined || d.batchStatus === 'saved') && Array.from(p.djName.trim()).length >= 1 && Array.from(p.djName.trim()).length <= 12)
    && typeof p.isManualEdited === 'boolean'
    && ['verified', 'mismatch', 'failed', 'rate_limited', 'manual'].includes(p.ocrStatus)
    && [undefined, null, 'AC', 'INF'].includes(p.playEnv)
    && [undefined, null, '正規', 'MIRROR', 'RANDOM', 'R-RANDOM', 'S-RANDOM', 'FLIP', 'UNKNOWN'].includes(p.playOption)
    && (p.ocrToken === undefined || typeof p.ocrToken === 'string')
    && (p.exScore === null ? p.missCount == null && p.ocrExScore == null && p.ocrMissCount == null && p.pgreat == null && p.great == null && p.bad == null && p.poor == null && !p.ocrToken : validateSubmissionBounds({ ...p, exScore: p.exScore }).ok);
}

function pack(draft: ScoreDraft, image: Uint8Array): Uint8Array {
  const header = new TextEncoder().encode(JSON.stringify(draft));
  const bytes = new Uint8Array(4 + header.length + image.length);
  new DataView(bytes.buffer).setUint32(0, header.length);
  bytes.set(header, 4);
  bytes.set(image, 4 + header.length);
  return bytes;
}

function unpack(bytes: Uint8Array): SavedScoreDraft {
  const headerLength = new DataView(toSafeArrayBuffer(bytes)).getUint32(0);
  if (headerLength > 65536 || headerLength + 4 >= bytes.length) throw new Error('Invalid draft header');
  const draft: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(4, 4 + headerLength)));
  if (!isDraft(draft)) throw new Error('Invalid draft');
  const image = bytes.slice(4 + headerLength);
  if (sha256Hex(image) !== draft.imageSha256) throw new Error('Invalid draft image');
  if (!draft.verificationTier) {
    draft.verificationTier = draft.payload.ocrStatus === 'verified' && draft.payload.ocrToken && !draft.payload.isManualEdited ? 'auto_approved' : 'needs_review_manual_input';
  }
  if (!['auto_approved', 'needs_review_with_defaults', 'needs_review_manual_input'].includes(draft.verificationTier)) throw new Error('Invalid verification tier');
  if (draft.verificationTier === 'needs_review_manual_input') {
    draft.payload = { ...draft.payload, exScore: null, missCount: null, ocrExScore: null, ocrMissCount: null,
      pgreat: null, great: null, bad: null, poor: null, isManualEdited: false,
      ocrStatus: draft.payload.ocrStatus === 'verified' ? 'mismatch' : draft.payload.ocrStatus };
    delete draft.payload.ocrToken;
  }
  return { draft, bytes: image, image: new Blob([toSafeArrayBuffer(image)], { type: draft.mimeType }) };
}

/** One atomic document keeps the signed reading and its exact upload bytes inseparable. */
export class ScoreDraftStore {
  constructor(private readonly appDb: DraftDatabase, private readonly opfs: DraftStorage) {}

  async load(tournamentUuid: string, chartId: number, remoteTournamentId: string, includeStaged = false): Promise<SavedScoreDraft | null> {
    const evidencePath = await this.appDb.getEvidenceRelativePath(tournamentUuid, chartId);
    const path = `${evidencePath}.submission`;
    if (!await this.opfs.fileExists(path)) return null;
    const evidence = await this.appDb.getEvidenceRecord(tournamentUuid, chartId);
    if (!evidence || evidence.fileDeleted) {
      await this.opfs.deleteFile(path);
      return null;
    }
    // Storage errors propagate: an unreadable draft must never look like an unsubmitted score.
    const stored = await this.opfs.readFile(path);
    let saved: SavedScoreDraft;
    try { saved = unpack(stored); } catch {
      await this.opfs.deleteFile(path);
      return null;
    }
    const evidenceExists = await this.opfs.fileExists(evidencePath);
    if (saved.draft.remoteTournamentId !== remoteTournamentId
      || saved.draft.evidenceSha256 !== evidence.sha256 || saved.draft.evidenceUpdateSeq !== evidence.updateSeq
      || !evidenceExists || sha256Hex(await this.opfs.readFile(evidencePath)) !== evidence.sha256) {
      await this.opfs.deleteFile(path);
      return null;
    }
    return saved.draft.batchStatus === 'reading_complete' && !includeStaged ? null : saved;
  }

  async save(tournamentUuid: string, chartId: number, saved: SavedScoreDraft): Promise<void> {
    if (!isDraft(saved.draft) || sha256Hex(saved.bytes) !== saved.draft.imageSha256) throw new Error('Invalid draft');
    const evidence = await this.appDb.getEvidenceRecord(tournamentUuid, chartId);
    const evidencePath = await this.appDb.getEvidenceRelativePath(tournamentUuid, chartId);
    if (!evidence || evidence.fileDeleted || evidence.sha256 !== saved.draft.evidenceSha256
      || evidence.updateSeq !== saved.draft.evidenceUpdateSeq
      || sha256Hex(await this.opfs.readFile(evidencePath)) !== evidence.sha256) throw new Error('Evidence changed');
    await this.opfs.writeFileAtomic(`${evidencePath}.submission`, pack(saved.draft, saved.bytes), {
      validate: async (bytes) => { unpack(bytes); },
    });
    const readBack = await this.load(tournamentUuid, chartId, saved.draft.remoteTournamentId, saved.draft.batchStatus === 'reading_complete');
    if (readBack?.draft.revision !== saved.draft.revision
      || readBack.draft.submissionStatus !== saved.draft.submissionStatus) throw new Error('Draft write was not confirmed');
  }
}
