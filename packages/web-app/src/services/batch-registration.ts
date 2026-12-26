import type { TournamentDetailChart, TournamentDetailItem } from '@iidx/db';
import { classifyScoreAttackOcrTier, sha256Hex } from '@iidx/shared';
import type { ScoreAttackOcrResponse, ScoreAttackPlayEnv, ScoreAttackPlayOption } from '@iidx/shared';
import { MAX_CHART_ROWS } from '../pages/create-tournament-draft';
import { loadImageBitmapFromBytes, reencodeImageToJpeg, reencodeImageToWebp, toSafeArrayBuffer } from '../utils/image';
import type { EncodedWebpImageResult } from '../utils/image';
import type { AppServices } from './app-services';
import { ScoreAttackClientError } from './score-attack-client';
import { ScoreDraftStore } from './score-draft';
import type { SavedScoreDraft, ScoreDraft } from './score-draft';

export const BATCH_READ_INTERVAL_MS = 6100;
export const BATCH_READ_COOLDOWN_MS = 60_000;

export const batchPlayOptions: readonly ScoreAttackPlayOption[] = ['正規', 'MIRROR', 'RANDOM', 'R-RANDOM', 'S-RANDOM', 'FLIP', 'UNKNOWN'];

type Services = Pick<AppServices, 'appDb' | 'opfs' | 'scoreAttackClient'>;
type Upload = Pick<EncodedWebpImageResult, 'bytes' | 'blob' | 'mimeType'>;
type Evidence = { jpeg: Blob; sha256: string; updateSeq: number; upload?: Upload };
type Status = 'empty' | 'preparing' | 'paused' | 'queued' | 'reading' | 'waiting' | 'complete' | 'unavailable';
type ImgError = 'submit_evidence.error.quota_exceeded' | 'submit_evidence.error.save_failed';
export type BatchChartSettings = { playEnv?: ScoreAttackPlayEnv | undefined; playOption?: ScoreAttackPlayOption | undefined };
type Player = { djName: string; playEnv: ScoreAttackPlayEnv };

export interface BatchChart {
  chart: TournamentDetailChart;
  status: Status;
  evidence?: Evidence;
  reading?: SavedScoreDraft | undefined;
  finalized?: SavedScoreDraft | undefined;
  error?: ImgError | 'score_attack.draft.load_failed' | 'score_attack.draft.save_failed' | undefined;
  retryAt?: number | undefined;
  retried?: boolean;
  writing?: boolean;
}

type Snapshot = { charts: BatchChart[]; loading: boolean; loadFailed: boolean; player: Player };
type Job = { chartId: number; retryNow: boolean };

// Navigation preserves the pace and never opens a second request while an old one is in flight.
export class BatchReadPacer {
  running: Promise<void> | null = null;
  lastStart = -Infinity;
  cooldownUntil = 0;

  readyAt(retryNow: boolean): number {
    return Math.max(this.lastStart + BATCH_READ_INTERVAL_MS, retryNow ? 0 : this.cooldownUntil);
  }
}

const pagePacer = new BatchReadPacer();

export class BatchRegistration {
  private snapshot: Snapshot;
  private readonly listeners = new Set<() => void>();
  private readonly writes = new Set<Promise<unknown>>();
  private readonly queue: Job[] = [];
  private readonly store: ScoreDraftStore;
  private readonly remoteId: string;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private openGeneration = 0;
  private active = false;
  private saving = false;
  private readingJob: Job | undefined;

  constructor(private readonly services: Services, private readonly detail: TournamentDetailItem,
    private readonly pacer = pagePacer) {
    this.store = new ScoreDraftStore(services.appDb, services.opfs);
    this.remoteId = detail.remoteTournamentId!;
    this.snapshot = {
      charts: detail.charts.slice(0, MAX_CHART_ROWS).map(chart => ({ chart, status: 'empty' })),
      loading: true,
      loadFailed: false,
      player: { djName: '', playEnv: 'AC' },
    };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = () => this.snapshot;

  private update(snapshot: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...snapshot };
    this.listeners.forEach(listener => listener());
  }

  private patch(chartId: number, changes: Partial<BatchChart>) {
    this.update({ charts: this.snapshot.charts.map(slot => slot.chart.chartId === chartId ? { ...slot, ...changes } : slot) });
  }

  private slot(chartId: number): BatchChart {
    return this.snapshot.charts.find(slot => slot.chart.chartId === chartId)!;
  }

  async open() {
    this.active = true;
    const generation = ++this.openGeneration;
    this.update({ loading: true, loadFailed: false });
    try {
      const [profile, charts] = await Promise.all([
        this.services.appDb.getPlayerProfile(),
        Promise.all(this.snapshot.charts.map(async ({ chart }) => {
          try {
            return await this.loadChart(chart);
          } catch {
            return { chart, status: 'unavailable', error: 'score_attack.draft.load_failed' } satisfies BatchChart;
          }
        })),
      ]);
      if (!this.active || generation !== this.openGeneration) return;
      const previousName = charts.find(slot => slot.finalized)?.finalized?.draft.payload.djName;
      this.update({ charts, player: { djName: profile.djName || previousName || '', playEnv: profile.defaultPlayEnv || 'AC' }, loading: false });
    } catch {
      if (this.active && generation === this.openGeneration) this.update({ loading: false, loadFailed: true });
    }
  }

  stop = () => {
    this.active = false;
    this.queue.length = 0;
    this.readingJob = undefined;
    clearTimeout(this.timer);
  };

  async leave() {
    if (this.saving) return false;
    this.stop();
    await Promise.allSettled(this.writes);
    return true;
  }

  private async loadChart(chart: TournamentDetailChart): Promise<BatchChart> {
    const { appDb, opfs } = this.services;
    const uuid = this.detail.tournamentUuid;
    const record = await appDb.getEvidenceRecord(uuid, chart.chartId);
    if (!record || record.fileDeleted) return { chart, status: 'empty' };
    const path = await appDb.getEvidenceRelativePath(uuid, chart.chartId);
    if (!await opfs.fileExists(path)) return { chart, status: 'empty' };
    const bytes = await opfs.readFile(path);
    if (sha256Hex(bytes) !== record.sha256) throw new Error('Evidence changed');
    const jpeg = new Blob([toSafeArrayBuffer(bytes)], { type: 'image/jpeg' });
    const reading = await this.store.load(uuid, chart.chartId, this.remoteId, true);
    if (!reading) return { chart, status: 'paused', evidence: { jpeg, sha256: record.sha256, updateSeq: record.updateSeq } };
    return { chart, status: 'complete', evidence: {
      jpeg, sha256: record.sha256, updateSeq: record.updateSeq,
      upload: { blob: reading.image, bytes: reading.bytes, mimeType: reading.draft.mimeType },
    }, reading, finalized: reading.draft.batchStatus === 'reading_complete' ? undefined : reading };
  }

  private track<T>(write: Promise<T>): Promise<T> {
    this.writes.add(write);
    return write.finally(() => this.writes.delete(write));
  }

  async pick(chartId: number, file: File) {
    const previous = this.slot(chartId);
    if (!this.active || this.snapshot.loading || this.saving || previous.status === 'preparing' || previous.writing) return;
    this.invalidateRead(chartId);
    this.enqueue(chartId);
    this.patch(chartId, { status: 'preparing', error: undefined });
    try {
      const evidence = await this.track(this.saveImage(chartId, file));
      if (!this.active) return;
      const finalized = previous.finalized?.draft.evidenceSha256 === evidence.sha256
        && previous.finalized.draft.evidenceUpdateSeq === evidence.updateSeq ? previous.finalized : undefined;
      this.patch(chartId, { evidence, status: 'queued', reading: undefined, finalized, retryAt: undefined, retried: false });
    } catch (error) {
      this.removeJob(chartId);
      const status = ['preparing', 'queued', 'waiting', 'reading'].includes(previous.status) ? 'paused' : previous.status;
      this.patch(chartId, { ...previous, status, error: error instanceof DOMException && error.name === 'QuotaExceededError'
        ? 'submit_evidence.error.quota_exceeded' : 'submit_evidence.error.save_failed' });
    } finally {
      this.pump();
    }
  }

  private async saveImage(chartId: number, file: File): Promise<Evidence> {
    const { appDb, opfs } = this.services;
    const tournamentUuid = this.detail.tournamentUuid;
    const [jpeg, upload] = await Promise.all([reencodeImageToJpeg(file), reencodeImageToWebp(file)]);
    const path = await appDb.getEvidenceRelativePath(tournamentUuid, chartId);
    const old = await appDb.getEvidenceRecord(tournamentUuid, chartId);
    const hash = sha256Hex(jpeg.bytes);
    const hasJpeg = await opfs.fileExists(path);
    if (old && !old.fileDeleted && old.sha256 === hash && hasJpeg && sha256Hex(await opfs.readFile(path)) === hash) {
      return { jpeg: jpeg.blob, sha256: hash, updateSeq: old.updateSeq, upload };
    }

    const oldImage = hasJpeg ? await opfs.readFile(path) : null;
    const draftPath = path + '.submission';
    const oldDraft = await opfs.fileExists(draftPath) ? await opfs.readFile(draftPath) : null;
    await opfs.writeFileAtomic(path, jpeg.bytes, {
      validate: async bytes => { (await loadImageBitmapFromBytes(bytes)).close(); },
    });
    try {
      const { updateSeq } = await appDb.upsertEvidenceMetadata({
        tournamentUuid, chartId, sha256: hash, width: jpeg.width, height: jpeg.height,
      });
      return { jpeg: jpeg.blob, sha256: hash, updateSeq, upload };
    } catch (error) {
      // Recover the old image and its draft if the metadata write did not commit.
      const current = await appDb.getEvidenceRecord(tournamentUuid, chartId);
      if (current && !current.fileDeleted && current.sha256 === hash) {
        return { jpeg: jpeg.blob, sha256: hash, updateSeq: current.updateSeq, upload };
      }
      if (oldImage) await opfs.writeFileAtomic(path, oldImage);
      else await opfs.deleteFile(path);
      if (oldDraft) await opfs.writeFileAtomic(draftPath, oldDraft);
      throw error;
    }
  }

  private enqueue(chartId: number, retryNow = false) {
    if (this.queue.some(job => job.chartId === chartId)) return;
    const job = { chartId, retryNow };
    if (retryNow) this.queue.unshift(job);
    else this.queue.push(job);
  }

  private removeJob(chartId: number) {
    const index = this.queue.findIndex(job => job.chartId === chartId);
    if (index >= 0) this.queue.splice(index, 1);
  }

  private invalidateRead(chartId: number) {
    if (this.readingJob?.chartId === chartId) this.readingJob = undefined;
  }

  resume(chartIds: number[]) {
    if (!this.active || this.saving) return;
    for (const chartId of chartIds) {
      const slot = this.slot(chartId);
      if (slot.writing || (slot.status !== 'paused' && slot.status !== 'complete')) continue;
      this.enqueue(chartId);
      this.patch(chartId, { status: 'queued', error: undefined, retried: false });
    }
    this.pump();
  }

  cancel(chartId: number) {
    const slot = this.slot(chartId);
    if (!this.active || this.saving || slot.writing || !['reading', 'queued', 'waiting'].includes(slot.status)) return;
    this.invalidateRead(chartId);
    this.removeJob(chartId);
    this.patch(chartId, { status: slot.reading ? 'complete' : 'paused', retryAt: undefined });
    this.pump();
  }

  retryNow(chartId: number) {
    const slot = this.slot(chartId);
    if (!this.active || this.saving || slot.status !== 'waiting' || slot.writing) return;
    this.removeJob(chartId);
    this.enqueue(chartId, true);
    this.patch(chartId, { status: 'queued', retryAt: undefined, retried: false });
    this.pump();
  }

  async imageOnly(chartId: number) {
    const slot = this.slot(chartId);
    if (!this.active || this.saving || slot.status !== 'waiting' || slot.writing || !slot.evidence) return;
    this.removeJob(chartId);
    // The endpoint did not accept the previous request. Keep the exact upload already prepared.
    const upload = slot.evidence.upload;
    if (!upload) return;
    await this.complete(slot, upload, undefined, 'busy');
    this.pump();
  }

  private pump = () => {
    clearTimeout(this.timer);
    const job = this.queue[0];
    if (!this.active || this.saving || !job) return;
    if (this.pacer.running) {
      void this.pacer.running.then(this.pump);
      return;
    }
    const slot = this.slot(job.chartId);
    if (slot.status === 'preparing' || slot.writing || !slot.evidence) return;
    const wait = Math.max(this.pacer.readyAt(job.retryNow), slot.retryAt ?? 0) - Date.now();
    if (wait > 0) {
      this.timer = setTimeout(this.pump, wait);
      return;
    }
    this.queue.shift();
    this.readingJob = job;
    this.patch(job.chartId, { status: 'reading', retryAt: undefined });
    this.pacer.running = this.read(job, slot).finally(() => {
      this.pacer.running = null;
      this.pump();
    });
  };

  private async read(job: Job, slot: BatchChart) {
    const { chartId } = slot.chart;
    const evidence = slot.evidence!;
    const { appDb, scoreAttackClient } = this.services;
    const isCurrent = () => this.active && this.readingJob === job;
    let upload: Upload;
    try {
      upload = evidence.upload ?? await reencodeImageToWebp(evidence.jpeg);
    } catch {
      if (isCurrent()) this.patch(chartId, { status: 'paused', error: 'submit_evidence.error.save_failed' });
      return;
    }
    if (!isCurrent()) return;
    this.patch(chartId, { evidence: { ...evidence, upload } });
    let result: ScoreAttackOcrResponse | undefined;
    let limited = false;
    try {
      if (scoreAttackClient.isAvailable()) {
        const browserId = await appDb.getOrCreateBrowserId();
        if (!isCurrent()) return;
        this.pacer.lastStart = Date.now();
        result = await scoreAttackClient.requestOcr(browserId, {
          image: upload.blob,
          ...(slot.chart.remoteSongId != null ? { songId: slot.chart.remoteSongId } : {}),
          ...(slot.chart.notes != null ? { notes: slot.chart.notes } : {}),
        });
        limited = result.ocrStatus === 'rate_limited';
      }
    } catch (error) {
      limited = error instanceof ScoreAttackClientError && error.status === 429;
    }
    if (limited) this.pacer.cooldownUntil = Date.now() + BATCH_READ_COOLDOWN_MS;
    if (!isCurrent()) return;
    if (limited) {
      if (!slot.retried) this.queue.unshift({ chartId, retryNow: false });
      this.patch(chartId, { status: 'waiting', retried: true, retryAt: slot.retried ? undefined : this.pacer.cooldownUntil });
      return;
    }
    await this.complete(this.slot(chartId), upload, result);
  }

  private async complete(slot: BatchChart, upload: Upload, result?: ScoreAttackOcrResponse, fallback: 'failed' | 'busy' = 'failed') {
    const { chartId, ruleType } = slot.chart;
    const evidence = slot.evidence!;
    const { payload, tier, reason } = readingPayload(result, ruleType, fallback);
    const reading: SavedScoreDraft = {
      bytes: upload.bytes,
      image: upload.blob,
      draft: {
        version: 1, batchStatus: 'reading_complete', revision: crypto.randomUUID(), remoteTournamentId: this.remoteId,
        verificationTier: tier, ...(reason && { verificationReason: reason }), evidenceSha256: evidence.sha256, evidenceUpdateSeq: evidence.updateSeq,
        mimeType: upload.mimeType, imageSha256: sha256Hex(upload.bytes), payload, submissionStatus: null,
      },
    };
    this.patch(chartId, { writing: true, retryAt: undefined });
    try {
      // A reread of a confirmed draft keeps the previous submission available until the user saves.
      if (!slot.finalized) await this.track(this.store.save(this.detail.tournamentUuid, chartId, reading));
      this.patch(chartId, { status: 'complete', reading, writing: false });
    } catch {
      this.patch(chartId, { status: 'paused', writing: false, error: 'score_attack.draft.save_failed' });
    }
  }

  async save(player: Player, overrides: Readonly<Record<number, BatchChartSettings>>): Promise<{ count: number; failed: number }> {
    if (this.saving || !this.active) return { count: 0, failed: 0 };
    this.saving = true;
    let count = 0;
    let failed = 0;
    const ready = this.snapshot.charts.filter(slot => canSaveBatchChart(slot, overrides[slot.chart.chartId]));
    try {
      for (const slot of ready) {
        const { chartId } = slot.chart;
        const reading = slot.reading!;
        const override = overrides[chartId];
        const saved: SavedScoreDraft = { ...reading, draft: { ...reading.draft, batchStatus: 'saved',
          revision: crypto.randomUUID(), submissionStatus: null, payload: {
            ...reading.draft.payload,
            djName: (slot.finalized === reading ? reading.draft.payload.djName : player.djName).trim(),
            playEnv: override?.playEnv ?? (slot.finalized === reading ? reading.draft.payload.playEnv ?? null : player.playEnv),
            playOption: override?.playOption ?? reading.draft.payload.playOption ?? 'UNKNOWN',
          },
        } };
        try {
          await this.track(this.store.save(this.detail.tournamentUuid, chartId, saved));
          this.patch(chartId, { reading: saved, finalized: saved, error: undefined });
          count += 1;
        } catch {
          this.patch(chartId, { error: 'score_attack.draft.save_failed' });
          failed += 1;
        }
      }
      return { count, failed };
    } finally {
      this.saving = false;
      this.pump();
    }
  }
}

export function canSaveBatchChart(slot: BatchChart, override?: BatchChartSettings): boolean {
  if (slot.status !== 'complete' || !slot.reading || slot.writing) return false;
  const { payload } = slot.reading.draft;
  return slot.finalized !== slot.reading || (override?.playEnv !== undefined && override.playEnv !== payload.playEnv)
    || (override?.playOption !== undefined && override.playOption !== payload.playOption);
}

function readingPayload(result: ScoreAttackOcrResponse | undefined, ruleType: TournamentDetailChart['ruleType'], fallback: 'failed' | 'busy') {
  const tier = result ? classifyScoreAttackOcrTier({ ...result, ruleType: ruleType ?? 'ex_score' }) : 'needs_review_manual_input';
  const extracted = result && 'extracted' in result ? result.extracted : null;
  const payload: ScoreDraft['payload'] = {
    djName: '', exScore: null, playEnv: extracted?.detectedEnv === 'UNKNOWN' ? null : extracted?.detectedEnv ?? null,
    playOption: extracted?.playOption ?? 'UNKNOWN', isManualEdited: false,
    ocrStatus: fallback === 'busy' ? 'rate_limited' : result?.ocrStatus === 'verified' ? 'mismatch' : result?.ocrStatus ?? 'failed',
  };
  if (tier !== 'needs_review_manual_input' && extracted) {
    Object.assign(payload, { exScore: extracted.exScore, missCount: extracted.missCount, pgreat: extracted.judge.pgreat,
      great: extracted.judge.great, bad: extracted.judge.bad, poor: extracted.judge.poor,
      ocrExScore: extracted.exScore, ocrMissCount: extracted.missCount,
      ...(tier === 'auto_approved' && result && 'ocrToken' in result && result.verified && result.ocrToken
        ? { ocrStatus: 'verified', ocrToken: result.ocrToken } : { ocrStatus: 'mismatch' }),
    });
  }
  const reason = tier !== 'needs_review_manual_input' ? undefined
    : !result || !('extracted' in result) ? fallback : !result.checks.withinNotesLimit ? 'bounds'
      : result.extracted.confidence === 'low' ? 'uncertain' : !result.checks.exScoreFormulaMatch ? 'score' : 'miss';
  return { payload, tier, reason };
}
