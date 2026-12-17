import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TournamentDetailChart, TournamentDetailItem } from '@iidx/db';

import { SubmitEvidencePage } from './SubmitEvidencePage';
import { sha256Hex } from '@iidx/shared';
import { ScoreDraftStore } from '../services/score-draft';
import { ScoreAttackClientError } from '../services/score-attack-client';

const mocks = vi.hoisted(() => ({
  appDb: {
    getEvidenceRecord: vi.fn(), getEvidenceRelativePath: vi.fn(), upsertEvidenceMetadata: vi.fn(),
    getPlayerProfile: vi.fn(), getOrCreateBrowserId: vi.fn(),
  },
  opfs: { readFile: vi.fn(), writeFileAtomic: vi.fn(), fileExists: vi.fn(), deleteFile: vi.fn() },
  scoreAttackClient: { isAvailable: vi.fn(), requestOcr: vi.fn(), submitScore: vi.fn() },
  reencode: vi.fn(),
  reencodeWebp: vi.fn(),
}));
vi.mock('../services/context', () => ({ useAppServices: () => mocks }));
vi.mock('../utils/image', () => ({
  reencodeImageToJpeg: mocks.reencode,
  reencodeImageToWebp: mocks.reencodeWebp,
  toSafeArrayBuffer: (bytes: Uint8Array) => bytes.buffer,
}));

const chart: TournamentDetailChart = {
  chartId: 100, title: 'AA', playStyle: 'SP', difficulty: 'ANOTHER', level: '12',
  resolveIssue: null, submitted: false, updateSeq: 0, needsSend: false, fileDeleted: false,
};
const detail = { tournamentUuid: '11111111-1111-4111-8111-111111111111' } as TournamentDetailItem;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

function renderPage(overrides: Partial<TournamentDetailChart> = {}, onSaved = vi.fn()) {
  render(<SubmitEvidencePage detail={detail} chart={{ ...chart, ...overrides }} onSaved={onSaved} />);
  return onSaved;
}
function selectImage() {
  fireEvent.change(document.querySelector('input[type="file"]:not([capture])')!, {
    target: { files: [new File(['image'], 'score.jpg', { type: 'image/jpeg' })] },
  });
}

describe('SubmitEvidencePage', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
    URL.createObjectURL = vi.fn(() => 'blob:score');
    URL.revokeObjectURL = vi.fn();
    mocks.appDb.getEvidenceRecord.mockResolvedValue(null);
    mocks.appDb.getEvidenceRelativePath.mockResolvedValue('evidence/100.jpg');
    mocks.opfs.writeFileAtomic.mockResolvedValue(undefined);
    mocks.appDb.upsertEvidenceMetadata.mockResolvedValue(undefined);
    mocks.reencode.mockResolvedValue({ bytes: new Uint8Array([1, 2]), blob: new Blob(['image']), width: 10, height: 10 });
  });
  afterEach(() => {
    cleanup();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.restoreAllMocks();
  });

  it.each([
    [{}, 'unregistered'],
    [{ updateSeq: 1, needsSend: true }, 'unshared'],
    [{ updateSeq: 1, needsSend: false }, 'shared'],
    [{ updateSeq: 1, fileDeleted: true }, 'unregistered'],
  ] as Array<[Partial<TournamentDetailChart>, string]>)('preserves the registration state for %j', (overrides, state) => {
    renderPage(overrides);
    const badge = screen.queryByTestId('submit-evidence-header-state-badge');
    if (state === 'shared') expect(badge).toBeNull();
    else expect(badge?.getAttribute('data-chart-state')).toBe(state);
    expect(screen.getByText('この端末に保存')).toBeTruthy();
    expect(screen.getByRole('button', { name: '画像を選んで保存' })).toBeTruthy();
    if (overrides.updateSeq && !overrides.fileDeleted) expect(screen.getByText(/保存済みの画像を置き換え/)).toBeTruthy();
    else expect(screen.queryByText(/保存済みの画像を置き換え/)).toBeNull();
  });

  it.each([false, true])('saves the selected image and returns the correct saved/replaced signal (%s)', async (replace) => {
    const onSaved = renderPage(replace ? { updateSeq: 1, needsSend: false } : {});
    selectImage();
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(replace ? 'replaced' : 'saved'));
    expect(mocks.opfs.writeFileAtomic).toHaveBeenCalledTimes(1);
    expect(mocks.appDb.upsertEvidenceMetadata).toHaveBeenCalledWith(expect.objectContaining({ chartId: 100, width: 10, height: 10 }));
    expect(screen.getByAltText('端末に登録したスコア画像')).toBeTruthy();
    expect(screen.getByTestId('submit-evidence-header-state-badge').getAttribute('data-chart-state')).toBe('unshared');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mocks.reencodeWebp).not.toHaveBeenCalled();
    expect(mocks.scoreAttackClient.requestOcr).not.toHaveBeenCalled();
    expect(screen.queryByTestId('score-draft-form')).toBeNull();
  });

  it('opens optional submission guidance from the help icon and returns focus on close', async () => {
    renderPage();
    expect(screen.queryByText(/登録した画像は/)).toBeNull();
    const help = screen.getByRole('button', { name: '画像登録の説明' });
    await userEvent.click(help);
    const dialog = screen.getByRole('dialog', { name: '画像登録の説明' });
    expect(within(dialog).getByText('登録した画像は、大会詳細の「スコアを提出」から共有します。')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: '閉じる' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(help);
    expect(mocks.reencode).not.toHaveBeenCalled();
  });

  it.each([
    [new DOMException('full', 'QuotaExceededError'), '端末の空き容量が不足しています'],
    [new Error('write failed'), '画像を保存できませんでした'],
  ])('explains save failure without reporting success (%s)', async (error, text) => {
    mocks.opfs.writeFileAtomic.mockRejectedValue(error);
    const onSaved = renderPage();
    selectImage();
    expect((await screen.findByRole('alert')).textContent).toContain(text);
    expect(onSaved).not.toHaveBeenCalled();
    expect(mocks.appDb.upsertEvidenceMetadata).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: '画像を選んで保存' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId('submit-evidence-header-state-badge').getAttribute('data-chart-state')).toBe('unregistered');
  });

  it('disables inputs and duplicate selections while saving', async () => {
    let finish!: () => void;
    mocks.opfs.writeFileAtomic.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const onSaved = renderPage();
    selectImage();
    await screen.findByRole('status');
    expect((screen.getByRole('button', { name: '保存中' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '画像登録の説明' }) as HTMLButtonElement).disabled).toBe(true);
    document.querySelectorAll<HTMLInputElement>('input[type="file"]').forEach(input => expect(input.disabled).toBe(true));
    selectImage();
    expect(mocks.reencode).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mocks.opfs.writeFileAtomic).toHaveBeenCalledTimes(1));
    finish();
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  describe('online local drafts', () => {
    const remoteDetail = { ...detail, remoteTournamentId: 'remote-1' };
    const onlineChart = { ...chart, remoteSongId: 'song-100', notes: 100, ruleType: 'ex_score' as const };
    const uploadBytes = new Uint8Array([82, 73, 70, 70, 99, 17]);
    let files: Map<string, Uint8Array>;
    let evidence: { sha256: string; updateSeq: number; fileDeleted: boolean; needsSend: boolean } | null;
    const verified = {
      ocrStatus: 'verified', verified: true, ocrToken: 'signed-reading',
      extracted: { exScore: 180, missCount: 3, judge: { pgreat: 85, great: 10, bad: 1, poor: 2 },
        detectedEnv: 'AC', detectedSide: '1P', playOption: 'RANDOM', confidence: 'high' },
      checks: { exScoreFormulaMatch: true, missCountFormulaMatch: true, withinNotesLimit: true },
    };
    function onlinePage(overrides: Partial<TournamentDetailChart> = {}, onSaved = vi.fn()) {
      const result = render(<SubmitEvidencePage detail={remoteDetail} chart={{ ...onlineChart, ...overrides }} onSaved={onSaved} />);
      return { ...result, onSaved };
    }
    async function readSelected() {
      selectImage();
      await waitFor(() => expect(mocks.scoreAttackClient.requestOcr).toHaveBeenCalledTimes(1));
      await waitFor(() => expect((screen.getByRole('button', { name: 'この内容で保存' }) as HTMLButtonElement).disabled).toBe(false));
    }
    async function loadSaved() {
      return new ScoreDraftStore(mocks.appDb as never, mocks.opfs as never).load(detail.tournamentUuid, chart.chartId, 'remote-1');
    }
    beforeEach(() => {
      files = new Map();
      evidence = null;
      mocks.appDb.getEvidenceRecord.mockImplementation(async () => evidence);
      mocks.appDb.getPlayerProfile.mockResolvedValue({ djName: 'PLAYER', defaultPlayEnv: 'INF' });
      mocks.appDb.getOrCreateBrowserId.mockResolvedValue('browser-id');
      mocks.appDb.upsertEvidenceMetadata.mockImplementation(async ({ sha256 }) => {
        evidence = { sha256, updateSeq: (evidence?.updateSeq ?? 0) + 1, fileDeleted: false, needsSend: true };
      });
      mocks.opfs.fileExists.mockImplementation(async (path: string) => files.has(path));
      mocks.opfs.readFile.mockImplementation(async (path: string) => {
        if (!files.has(path)) throw new Error('missing');
        return files.get(path)!;
      });
      mocks.opfs.deleteFile.mockImplementation(async (path: string) => { files.delete(path); });
      mocks.opfs.writeFileAtomic.mockImplementation(async (path: string, bytes: Uint8Array) => { files.set(path, bytes.slice()); });
      mocks.reencodeWebp.mockResolvedValue({ bytes: uploadBytes, blob: new Blob([uploadBytes], { type: 'image/webp' }),
        width: 1080, height: 800, mimeType: 'image/webp' });
      mocks.scoreAttackClient.isAvailable.mockReturnValue(true);
      mocks.scoreAttackClient.requestOcr.mockResolvedValue(verified);
    });


    it.each(['verified', 'sub', 'failed', 'rate_limited', 'mismatch', 'low'] as const)('saves the classified %s result without player score inputs', async status => {
      if (status === 'sub') mocks.scoreAttackClient.requestOcr.mockResolvedValueOnce({ ...verified, ocrStatus: 'mismatch', verified: false, checks: { ...verified.checks, missCountFormulaMatch: false } });
      if (status === 'mismatch') mocks.scoreAttackClient.requestOcr.mockResolvedValueOnce({ ...verified, ocrStatus: 'mismatch', verified: false, checks: { ...verified.checks, exScoreFormulaMatch: false } });
      if (status === 'low') mocks.scoreAttackClient.requestOcr.mockResolvedValueOnce({ ...verified, extracted: { ...verified.extracted, confidence: 'low' } });
      if (status === 'failed' || status === 'rate_limited') mocks.scoreAttackClient.requestOcr.mockResolvedValueOnce({ ocrStatus: status, verified: false, fallbackToManual: true });
      const { onSaved } = onlinePage();
      selectImage();
      await waitFor(() => expect(mocks.scoreAttackClient.requestOcr).toHaveBeenCalledTimes(1));
      const save = screen.getByRole('button', { name: status === 'verified' ? 'この内容で下書き保存（自動承認予定）' : status === 'sub' ? 'このまま要検証で保存' : '画像のみで要検証として保存' });
      const title = status === 'verified' ? 'OK（自動承認）' : status === 'sub' ? '要検証（読取値あり）' : '要検証（主催者入力）';
      const notice = status === 'verified' ? 'このまま提出できます。' : status === 'sub' ? 'このまま提出できます。主催者が確認します。' : '読み取れませんでした。撮り直すか、画像のみで提出してください。';
      expect(screen.getByText(title).closest('[role="alert"]')).not.toBeNull();
      expect(screen.getByText(notice)).toBeTruthy();
      expect(document.body.textContent).not.toContain('検算');
      if (status === 'verified') expect(screen.getAllByText('✓ 読取済')).toHaveLength(2);
      else if (status === 'sub') {
        expect(screen.getByText('✓ 読取済')).toBeTruthy();
        expect(screen.getByText('主催者が確認')).toBeTruthy();
      } else {
        expect(screen.getAllByText('主催者が入力')).toHaveLength(2);
        expect(screen.getByText(status === 'failed' ? '読み取り失敗' : status === 'rate_limited' ? '混雑しています' : status === 'low' ? '画像が不鮮明です' : 'スコアを確認できません')).toBeTruthy();
      }
      expect(screen.queryByRole('textbox', { name: 'EX SCORE' })).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'MISS COUNT' })).toBeNull();
      if (status === 'verified') {
        fireEvent.change(screen.getByRole('textbox', { name: /DJ NAME/ }), { target: { value: 'OTHER' } });
        await userEvent.click(screen.getAllByRole('combobox')[0]!);
        await userEvent.click(screen.getByRole('option', { name: 'INFINITAS' }));
        await userEvent.click(screen.getAllByRole('combobox')[1]!);
        await userEvent.click(screen.getByRole('option', { name: 'MIRROR' }));
      }
      await userEvent.click(save);
      await waitFor(() => expect(onSaved).toHaveBeenCalled());
      const saved = (await loadSaved())!;
      expect(saved.bytes).toEqual(uploadBytes);
      expect(saved.draft.payload.isManualEdited).toBe(false);
      if (status === 'verified') {
        expect(saved.draft.payload.ocrToken).toBe('signed-reading');
        expect(saved.draft.payload).toMatchObject({ djName: 'OTHER', playEnv: 'INF', playOption: 'MIRROR' });
      }
      else expect(saved.draft.payload.ocrToken).toBeUndefined();
      if (!['verified','sub'].includes(status)) {
        expect(saved.draft.payload.exScore).toBeNull();
        expect(saved.draft.payload.ocrExScore).toBeNull();
        expect(saved.draft.payload.pgreat).toBeNull();
      } else expect(saved.draft.payload.exScore).toBe(180);
      expect(mocks.scoreAttackClient.submitScore).not.toHaveBeenCalled();
    });
    it('rereads provisional values through the retry menu', async () => {
      mocks.scoreAttackClient.requestOcr.mockResolvedValueOnce({ ...verified, ocrStatus: 'mismatch', verified: false, checks: { ...verified.checks, missCountFormulaMatch: false } });
      onlinePage(); selectImage();
      const retry = await screen.findByRole('button', { name: '再読取 / 撮り直す' });
      await userEvent.click(retry);
      await userEvent.click(screen.getByRole('menuitem', { name: 'もう一度読み取る' }));
      await screen.findByRole('button', { name: 'この内容で下書き保存（自動承認予定）' });
      expect(mocks.scoreAttackClient.requestOcr).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('textbox', { name: 'EX SCORE' })).toBeNull();
    });
  });
});
