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

    it('keeps verified scores read-only with organizer guidance and preserves the exact upload bytes through metadata edits', async () => {
      const { onSaved } = onlinePage();
      await readSelected();
      expect(mocks.reencodeWebp).toHaveBeenCalledTimes(1);
      expect(mocks.scoreAttackClient.requestOcr).toHaveBeenCalledWith('browser-id', expect.objectContaining({ songId: 'song-100', notes: 100 }));
      expect(screen.getByTestId('score-draft-status').className).toContain('colorSuccess');
      const score = screen.getByRole('textbox', { name: 'EX SCORE' }) as HTMLInputElement;
      const miss = screen.getByRole('textbox', { name: 'MISS COUNT' }) as HTMLInputElement;
      expect(score.readOnly).toBe(true);
      expect(miss.readOnly).toBe(true);
      expect(score.value).toBe('180');
      expect(miss.value).toBe('3');
      expect(screen.queryByRole('button', { name: /手動で修正/ })).toBeNull();
      expect(screen.getByText('読取結果が違う場合はそのまま提出し、主催者へ連絡してください。主催者が管理画面で数値を修正して承認できます。')).toBeTruthy();
      await userEvent.type(score, '9');
      await userEvent.type(miss, '9');
      fireEvent.change(score, { target: { value: '179' } });
      fireEvent.change(miss, { target: { value: '2' } });
      expect(score.value).toBe('180');
      expect(miss.value).toBe('3');
      fireEvent.change(screen.getByRole('textbox', { name: /DJ NAME/ }), { target: { value: 'OTHER' } });
      const selects = screen.getAllByRole('combobox');
      await userEvent.click(selects[0]!);
      await userEvent.click(screen.getByRole('option', { name: 'INFINITAS' }));
      await userEvent.click(selects[1]!);
      await userEvent.click(screen.getByRole('option', { name: 'MIRROR' }));
      expect(score.readOnly).toBe(true);
      expect(miss.readOnly).toBe(true);
      expect(onSaved).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', { name: 'この内容で保存' }));
      await waitFor(() => expect(onSaved).toHaveBeenCalledWith('saved'));
      const saved = (await loadSaved())!;
      expect(saved.bytes).toEqual(uploadBytes);
      expect(saved.draft.imageSha256).toBe(sha256Hex(uploadBytes));
      expect(saved.draft.payload).toMatchObject({ djName: 'OTHER', exScore: 180, missCount: 3, ocrToken: 'signed-reading', isManualEdited: false, playEnv: 'INF', playOption: 'MIRROR' });
      expect(saved.draft.submissionStatus).toBeNull();
      expect(mocks.scoreAttackClient.submitScore).not.toHaveBeenCalled();
    });

    it('opens manual correction after a rate-limited reread and saves without the signed reading', async () => {
      onlinePage();
      await readSelected();
      mocks.scoreAttackClient.requestOcr.mockResolvedValueOnce({ ocrStatus: 'rate_limited', verified: false, fallbackToManual: true });
      await userEvent.click(screen.getByRole('button', { name: 'もう一度読み取る' }));
      await screen.findByText('自動読取が混み合っています。手入力するか、時間をおいて再試行してください。');
      const score = screen.getByRole('textbox', { name: 'EX SCORE' }) as HTMLInputElement;
      expect(score.readOnly).toBe(false);
      fireEvent.change(score, { target: { value: '179' } });
      expect(screen.getByTestId('score-draft-status').className).toContain('colorWarning');
      await userEvent.click(screen.getByRole('button', { name: 'この内容で保存' }));
      await waitFor(async () => expect((await loadSaved())?.draft.payload.isManualEdited).toBe(true));
      expect((await loadSaved())!.draft.payload.ocrToken).toBeUndefined();
      expect((await loadSaved())!.draft.payload.ocrExScore).toBe(180);
      expect((await loadSaved())!.draft.payload.ocrStatus).toBe('rate_limited');
      expect((await loadSaved())!.draft.payload.isManualEdited).toBe(true);
      expect((await loadSaved())!.draft.payload.ocrToken).toBeUndefined();
    });

    it.each(['rate_limited', 'mismatch', 'failed', 'network', '429'] as const)('opens manual entry on %s and permits another reading', async status => {
      if (status === 'mismatch') mocks.scoreAttackClient.requestOcr.mockResolvedValueOnce({ ...verified, ocrStatus: 'mismatch', verified: false });
      else if (status === 'network' || status === '429') mocks.scoreAttackClient.requestOcr.mockRejectedValueOnce(new ScoreAttackClientError('network', 'test', undefined, status === '429' ? 429 : undefined));
      else mocks.scoreAttackClient.requestOcr.mockResolvedValueOnce({ ocrStatus: status, verified: false, fallbackToManual: true });
      onlinePage();
      await readSelected();
      expect((screen.getByRole('textbox', { name: 'EX SCORE' }) as HTMLInputElement).readOnly).toBe(false);
      expect((screen.getByRole('textbox', { name: 'MISS COUNT' }) as HTMLInputElement).readOnly).toBe(false);
      expect(screen.getByTestId('score-draft-status').className).toContain('colorWarning');
      if (status === 'mismatch') expect(screen.getByText('読取参考値：EX SCORE 180 / MISS COUNT 3')).toBeTruthy();
      fireEvent.change(screen.getByRole('textbox', { name: 'EX SCORE' }), { target: { value: '179' } });
      fireEvent.change(screen.getByRole('textbox', { name: 'MISS COUNT' }), { target: { value: '2' } });
      await userEvent.click(screen.getByRole('button', { name: 'この内容で保存' }));
      await waitFor(async () => expect((await loadSaved())?.draft.payload.isManualEdited).toBe(true));
      expect((await loadSaved())!.draft.payload.ocrToken).toBeUndefined();
      await userEvent.click(screen.getByRole('button', { name: 'もう一度読み取る' }));
      await waitFor(() => expect(screen.getByTestId('score-draft-status').getAttribute('data-verified')).toBe('true'));
      expect(mocks.scoreAttackClient.requestOcr.mock.calls[1]![1].image).toBe(mocks.scoreAttackClient.requestOcr.mock.calls[0]![1].image);
    });

    it.each([100, null] as const)('validates score/miss upper bounds with notes %s before local saving', async notes => {
      mocks.scoreAttackClient.isAvailable.mockReturnValue(false);
      const { onSaved } = onlinePage({ notes, ruleType: 'miss_count' });
      selectImage();
      const save = screen.getByRole('button', { name: 'この内容で保存' });
      await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
      fireEvent.change(screen.getByRole('textbox', { name: 'EX SCORE' }), { target: { value: String(notes ? notes * 2 + 1 : 10001) } });
      await userEvent.click(save);
      expect(screen.getByRole('alert').textContent).toContain('MISS COUNTも入力');
      fireEvent.change(screen.getByRole('textbox', { name: 'MISS COUNT' }), { target: { value: '0' } });
      await userEvent.click(save);
      expect(screen.getByRole('alert').textContent).toContain(`0〜${notes ? 200 : 10000}`);
      fireEvent.change(screen.getByRole('textbox', { name: 'EX SCORE' }), { target: { value: '0' } });
      fireEvent.change(screen.getByRole('textbox', { name: 'MISS COUNT' }), { target: { value: String(notes ? notes + 1 : 5001) } });
      await userEvent.click(save);
      expect(screen.getByRole('alert').textContent).toContain(`0〜${notes ?? 5000}`);
      expect(onSaved).not.toHaveBeenCalled();
      fireEvent.change(screen.getByRole('textbox', { name: 'MISS COUNT' }), { target: { value: '0' } });
      await userEvent.click(save);
      await waitFor(() => expect(onSaved).toHaveBeenCalled());
      expect((await loadSaved())!.draft.payload).toMatchObject({ ocrStatus: 'manual', isManualEdited: true });
      expect((await loadSaved())!.draft.payload.ocrToken).toBeUndefined();
      expect(mocks.scoreAttackClient.requestOcr).not.toHaveBeenCalled();
      expect(mocks.scoreAttackClient.submitScore).not.toHaveBeenCalled();
    });

    it('restores verified scores as read-only while allowing metadata edits and invalidating replacement tokens', async () => {
      const first = onlinePage();
      await readSelected();
      await userEvent.click(screen.getByRole('button', { name: 'この内容で保存' }));
      await waitFor(() => expect(first.onSaved).toHaveBeenCalled());
      first.unmount();
      mocks.scoreAttackClient.requestOcr.mockClear();
      const second = onlinePage({ updateSeq: 1, needsSend: true });
      await waitFor(() => expect((screen.getByRole('textbox', { name: 'EX SCORE' }) as HTMLInputElement).value).toBe('180'));
      expect(screen.getByAltText('端末に登録したスコア画像')).toBeTruthy();
      expect(mocks.scoreAttackClient.requestOcr).not.toHaveBeenCalled();
      expect((screen.getByRole('textbox', { name: 'EX SCORE' }) as HTMLInputElement).readOnly).toBe(true);
      expect((screen.getByRole('textbox', { name: 'MISS COUNT' }) as HTMLInputElement).readOnly).toBe(true);
      expect(screen.queryByRole('button', { name: /手動で修正/ })).toBeNull();
      fireEvent.change(screen.getByRole('textbox', { name: /DJ NAME/ }), { target: { value: 'OTHER' } });
      await userEvent.click(screen.getByRole('button', { name: 'この内容で保存' }));
      await waitFor(() => expect(second.onSaved).toHaveBeenCalled());
      expect((await loadSaved())!.draft.payload.djName).toBe('OTHER');
      mocks.scoreAttackClient.requestOcr.mockResolvedValueOnce({ ocrStatus: 'failed', verified: false, fallbackToManual: true });
      selectImage();
      await waitFor(() => expect(mocks.scoreAttackClient.requestOcr).toHaveBeenCalledTimes(1));
      expect(await loadSaved()).toBeNull();
      expect((screen.getByRole('textbox', { name: 'EX SCORE' }) as HTMLInputElement).value).toBe('');
    });

    it('rejects empty or overlong DJ NAME while accepting 12 characters without direct submission', async () => {
      const { onSaved } = onlinePage();
      await readSelected();
      for (const value of ['', 'P'.repeat(13), '🎧'.repeat(13)]) {
        fireEvent.change(screen.getByRole('textbox', { name: /DJ NAME/ }), { target: { value } });
        await userEvent.click(screen.getByRole('button', { name: 'この内容で保存' }));
        expect(screen.getByRole('alert').textContent).toContain(value ? '12文字以内' : 'DJ NAMEを入力してください');
        expect(onSaved).not.toHaveBeenCalled();
      }
      fireEvent.change(screen.getByRole('textbox', { name: /DJ NAME/ }), { target: { value: '🎧'.repeat(12) } });
      await userEvent.click(screen.getByRole('button', { name: 'この内容で保存' }));
      await waitFor(() => expect(onSaved).toHaveBeenCalled());
      expect((await loadSaved())!.draft.payload.djName).toBe('🎧'.repeat(12));
      expect(mocks.scoreAttackClient.submitScore).not.toHaveBeenCalled();
    });

    it('shows reading progress and ignores an old reading after image replacement', async () => {
      let finish!: (value: unknown) => void;
      mocks.scoreAttackClient.requestOcr.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      onlinePage();
      selectImage();
      await waitFor(() => expect(mocks.scoreAttackClient.requestOcr).toHaveBeenCalledTimes(1));
      expect(screen.getByText('スコアを読み取り中')).toBeTruthy();
      expect((screen.getByRole('button', { name: 'この内容で保存' }) as HTMLButtonElement).disabled).toBe(true);
      selectImage();
      await waitFor(() => expect(mocks.scoreAttackClient.requestOcr).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.getByTestId('score-draft-status').getAttribute('data-verified')).toBe('true'));
      await act(async () => { finish({ ...verified, extracted: { ...verified.extracted, exScore: 123 } }); });
      expect((screen.getByRole('textbox', { name: 'EX SCORE' }) as HTMLInputElement).value).toBe('180');
    });
  });
});
