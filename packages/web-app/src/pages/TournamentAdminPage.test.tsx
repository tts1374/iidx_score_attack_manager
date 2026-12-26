import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TournamentAdminPage } from './TournamentAdminPage';
import { tournament, submission } from '../test/score-attack-fixtures';
import { ScoreAttackClientError } from '../services/score-attack-client';
import { scoreAttackAdminTokenKey } from '../utils/score-attack-route';

const client = vi.hoisted(() => ({
  getTournament: vi.fn(),
  listAdminSubmissions: vi.fn(),
  fetchEvidenceImage: vi.fn(),
  reviewSubmission: vi.fn(),
  updateAdminSettings: vi.fn(),
}));
vi.mock('../services/context', () => ({ useAppServices: () => ({ scoreAttackClient: client }) }));
beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  sessionStorage.setItem(scoreAttackAdminTokenKey('t1'), 'secret');
  client.getTournament.mockResolvedValue({ tournament });
  client.listAdminSubmissions.mockResolvedValue({
    counts: { total: 1, needsReview: 1, approved: 0, rejected: 0 },
    items: [submission],
  });
  client.fetchEvidenceImage.mockResolvedValue(new Blob(['image']));
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:evidence') });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  client.reviewSubmission.mockResolvedValue({ submission: { ...submission, status: 'approved' } });
});
afterEach(cleanup);
const mount = () => render(<TournamentAdminPage tournamentId="t1" onBack={vi.fn()} />);
describe('organizer review', () => {
  it('prefills read values, approves unchanged and releases evidence on filter switch', async () => {
    mount();
    const approve = await screen.findByRole('button', { name: '画像と一致・このまま承認' });
    expect((screen.getByLabelText(/EX SCORE/) as HTMLInputElement).value).toBe('1613');
    await screen.findByRole('img', { name: '証拠画像' });
    await userEvent.click(screen.getByRole('button', { name: '証拠画像を拡大' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: '閉じる' }));
    await userEvent.click(approve);
    expect(client.reviewSubmission).toHaveBeenCalledWith('t1', 'sub1', 'secret', {
      status: 'approved',
      exScore: 1613,
      missCount: 2,
      reviewNote: '',
    });
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:evidence'));
  });
  it('sends corrected scores and enforces score bounds', async () => {
    mount();
    await screen.findByRole('button', { name: '画像と一致・このまま承認' });
    const ex = screen.getByLabelText(/EX SCORE/);
    await userEvent.clear(ex);
    await userEvent.type(ex, '2001');
    expect((screen.getByRole('button', { name: '修正して承認' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.clear(ex);
    await userEvent.type(ex, '1600');
    await userEvent.click(screen.getByRole('button', { name: '修正して承認' }));
    expect(client.reviewSubmission.mock.calls[0]?.[3].exScore).toBe(1600);
  });
  it('requires both values for miss ranking but permits rejection without scores', async () => {
    client.getTournament.mockResolvedValue({
      tournament: { ...tournament, songs: [{ ...tournament.songs[0], ruleType: 'miss_count' }] },
    });
    client.listAdminSubmissions.mockResolvedValue({
      counts: { total: 1, needsReview: 1, approved: 0, rejected: 0 },
      items: [{ ...submission, exScore: null, missCount: null }],
    });
    mount();
    const approve = await screen.findByRole('button', { name: '承認' });
    expect((approve as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText(/EX SCORE/) as HTMLInputElement).value).toBe('');
    await userEvent.type(screen.getByLabelText(/EX SCORE/), '0');
    expect((approve as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByLabelText(/MISS COUNT/), '0');
    expect((approve as HTMLButtonElement).disabled).toBe(false);
    await userEvent.clear(screen.getByLabelText(/EX SCORE/));
    await userEvent.click(screen.getByRole('button', { name: '却下' }));
    expect(client.reviewSubmission.mock.calls[0]?.[3]).toEqual({ status: 'rejected', reviewNote: '' });
  });
  it('requests a password token on missing credentials and saves manual input', async () => {
    sessionStorage.clear();
    mount();
    const input = screen.getByLabelText('管理トークン');
    expect(input.getAttribute('type')).toBe('password');
    await userEvent.type(input, 'new-secret');
    await userEvent.click(screen.getByRole('button', { name: '開く' }));
    await screen.findByRole('button', { name: '画像と一致・このまま承認' });
    expect(sessionStorage.getItem(scoreAttackAdminTokenKey('t1'))).toBe('new-secret');
    expect(location.href).not.toContain('new-secret');
  });
  it.each([401, 403])('returns to organizer guidance for %s', async (status) => {
    client.listAdminSubmissions.mockRejectedValue(
      new ScoreAttackClientError('api', 'secret error', 'UNAUTHORIZED', status),
    );
    mount();
    expect(await screen.findByLabelText('管理トークン')).toBeTruthy();
    expect(screen.queryByText('secret error')).toBeNull();
  });
  it('rolls settings back and safely reports expired images', async () => {
    client.fetchEvidenceImage.mockRejectedValue(new ScoreAttackClientError('api', 'expired', 'IMAGE_EXPIRED', 410));
    client.updateAdminSettings.mockRejectedValue(new Error('save failed'));
    mount();
    await screen.findByText('画像は保存期間終了のため表示できません。');
    const toggle = screen.getByRole('switch', { name: '集計結果を公開する' });
    await userEvent.click(toggle);
    await waitFor(() => expect((toggle as HTMLInputElement).checked).toBe(true));
    expect(client.updateAdminSettings).toHaveBeenCalledWith('t1', 'secret', { isResultPublic: false });
  });
  it('defaults to all when there is no queue and allows approved entries to be rejected', async () => {
    client.listAdminSubmissions.mockResolvedValue({
      counts: { total: 1, needsReview: 0, approved: 1, rejected: 0 },
      items: [{ ...submission, status: 'approved' }],
    });
    mount();
    await screen.findByRole('button', { name: '承認' });
    await userEvent.click(screen.getByRole('button', { name: '却下' }));
    expect(client.reviewSubmission.mock.calls[0]?.[3].status).toBe('rejected');
  });
  it('hides loading state and allows retry when initial admin load fails', async () => {
    client.listAdminSubmissions.mockRejectedValueOnce(new Error('network error'));
    mount();
    expect((await screen.findByRole('alert')).textContent).toBe('読み込めませんでした。通信を確認してください。');
    expect(screen.queryByRole('status')).toBeNull();

    let finishRetry!: () => void;
    client.getTournament.mockReturnValueOnce(
      new Promise((resolve) => {
        finishRetry = () => resolve({ tournament });
      }),
    );

    await userEvent.click(screen.getByRole('button', { name: '再読み込み' }));
    expect(screen.getByRole('status').textContent).toBe('読み込み中…');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: '再読み込み' })).toBeNull();

    finishRetry();
    expect(await screen.findByRole('button', { name: '画像と一致・このまま承認' })).toBeTruthy();
    expect(client.listAdminSubmissions).toHaveBeenCalledTimes(2);
  });
  it.each(['missing clipboard', 'rejected write'])(
    'shows copy_error for %s and copies when available',
    async (failure) => {
      const originalDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      const clipboard =
        failure === 'missing clipboard' ? undefined : { writeText: vi.fn().mockRejectedValue(new Error('copy failed')) };
      try {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
        mount();
        const copy = await screen.findByRole('button', { name: '結果ページURLをコピー' });
        await userEvent.click(copy);
        expect(await screen.findByText('コピーできませんでした。ブラウザーの共有機能をお試しください。')).toBeTruthy();

        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
        await userEvent.click(copy);
        expect(writeText).toHaveBeenCalledTimes(1);
        expect(await screen.findByText('URLをコピーしました。')).toBeTruthy();
      } finally {
        if (originalDescriptor) {
          Object.defineProperty(navigator, 'clipboard', originalDescriptor);
        } else {
          Reflect.deleteProperty(navigator, 'clipboard');
        }
      }
    },
  );
});
