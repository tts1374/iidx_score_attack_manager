import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TournamentResultPage } from './TournamentResultPage';
import { results, richResults } from '../test/score-attack-fixtures';
import { ScoreAttackClientError } from '../services/score-attack-client';
import { scoreAttackAdminTokenKey } from '../utils/score-attack-route';

const client = vi.hoisted(() => ({ getResults: vi.fn() }));
vi.mock('../services/context', () => ({ useAppServices: () => ({ scoreAttackClient: client }) }));
beforeEach(() => {
  sessionStorage.clear();
  vi.resetAllMocks();
  client.getResults.mockResolvedValue(richResults);
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'share');
});
const open = () => render(<TournamentResultPage tournamentId="t1" onBack={vi.fn()} />);

describe('results', () => {
  it('renders the hero, three podium places, compact rows, and independent breakdown toggles', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole('heading', { name: '週末スコアタ杯 #12' });
    expect(screen.queryByRole('heading', { name: '結果発表' })).toBeNull();
    expect(screen.getByText('#IIDX_SA · 主催: 2TEN')).toBeTruthy();
    expect(screen.getByText('参加 5名')).toBeTruthy();
    expect(screen.getByText('承認 14件')).toBeTruthy();
    expect(screen.getByText('課題曲 3曲')).toBeTruthy();
    const podium = screen.getByRole('region', { name: 'TOP3 表彰台' });
    expect(
      within(podium)
        .getAllByText(/^(2TEN|RIVAL|NEON)$/)
        .map((node) => node.textContent),
    ).toEqual(['RIVAL', '2TEN', 'NEON']);
    const rows = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(rows).toHaveLength(5);
    const first = within(rows[0]!);
    const second = within(rows[1]!);
    expect(first.getByRole('button', { name: '曲別内訳を閉じる' }).getAttribute('aria-expanded')).toBe('true');
    expect(first.getByText('scar in the earth')).toBeTruthy();
    expect(second.queryByText('scar in the earth')).toBeNull();
    const expand = second.getByRole('button', { name: '曲別内訳を表示' });
    expect(expand.getAttribute('aria-expanded')).toBe('false');
    await user.click(expand);
    expect(second.getByText('scar in the earth')).toBeTruthy();
    expect(document.getElementById(expand.getAttribute('aria-controls')!)).toBeTruthy();
    await user.click(second.getByRole('button', { name: '曲別内訳を閉じる' }));
    expect(second.queryByText('scar in the earth')).toBeNull();
    await user.click(first.getByRole('button', { name: '曲別内訳を閉じる' }));
    expect(first.queryByText('scar in the earth')).toBeNull();
    expect(client.getResults).toHaveBeenCalledWith('t1', {});
  });

  it.each([1, 2])('adapts the podium to %i tied players and styles their actual ranks equally', async (count) => {
    client.getResults.mockResolvedValue({ ...results, overallRanking: results.overallRanking.slice(0, count) });
    open();
    const podium = await screen.findByRole('region', { name: 'TOP3 表彰台' });
    const ranks = within(podium).getAllByText('1位');
    expect(ranks).toHaveLength(count);
    expect(within(podium).queryByText('2位')).toBeNull();
    expect(new Set(ranks.map((rank) => rank.className)).size).toBe(1);
    expect(screen.getAllByRole('button', { name: '曲別内訳を閉じる' })).toHaveLength(count);
  });

  it('keeps medal color tied to rank even when the third podium entry is fourth', async () => {
    client.getResults.mockResolvedValue({
      ...richResults,
      overallRanking: richResults.overallRanking.map((entry, index) => ({ ...entry, rank: [1, 1, 4, 5, 6][index] })),
    });
    open();
    const podium = await screen.findByRole('region', { name: 'TOP3 表彰台' });
    expect(within(podium).getAllByText('1位')).toHaveLength(2);
    expect(within(podium).getByText('4位')).toBeTruthy();
    expect(within(podium).queryByText('3位')).toBeNull();
  });

  it('renders chart metadata, grades, score references and accessible selected tabs', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText('FINAL RESULTS');
    const tab = screen.getByRole('tab', { name: 'scar in the earth' });
    await user.click(tab);
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tab.id);
    expect(screen.getByText('DP ANOTHER ☆9')).toBeTruthy();
    expect(screen.getByText('EX SCORE 勝負')).toBeTruthy();
    expect(screen.getByText('MAX 2000')).toBeTruthy();
    expect(screen.getByText('AAA 1778')).toBeTruthy();
    const rows = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(within(rows[0]!).getByText('AAA')).toBeTruthy();
    expect(within(rows[1]!).getByText('AA')).toBeTruthy();
    expect(within(rows[0]!).getByText('1,812')).toBeTruthy();
    expect(within(rows[0]!).getByText('MAX -188')).toBeTruthy();
    expect(within(rows[0]!).getByText('AAA +34')).toBeTruthy();
    expect(within(rows[0]!).getByText('BP 1')).toBeTruthy();
  });

  it('preserves private organizer information and makes MISS COUNT the primary value', async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(scoreAttackAdminTokenKey('t1'), 'secret');
    client.getResults.mockResolvedValue({
      ...results,
      tournament: { ...results.tournament, isResultPublic: false },
      songRankings: [
        { ...results.songRankings[0], song: { ...results.songRankings[0]!.song, ruleType: 'miss_count' } },
      ],
    });
    open();
    await screen.findByRole('alert');
    expect(screen.getAllByText('非公開プレビュー（主催者表示）')).toHaveLength(2);
    expect(client.getResults).toHaveBeenCalledWith('t1', { adminToken: 'secret' });
    await user.click(screen.getByRole('tab', { name: 'scar in the earth' }));
    expect(screen.getByText('MISS COUNT 勝負')).toBeTruthy();
    expect(screen.getByText('MISS COUNT が少ない順のランキングです。')).toBeTruthy();
    const row = within(screen.getByRole('list')).getAllByRole('listitem')[0]!;
    const primary = within(row).getByText('2');
    expect(primary.previousElementSibling?.textContent).toBe('MISS COUNT');
    expect(within(row).getByText('EX 1613')).toBeTruthy();
    expect(within(row).queryByText('BP 2')).toBeNull();
  });

  it('handles null metadata without extra separators or reference pills', async () => {
    const user = userEvent.setup();
    client.getResults.mockResolvedValue({
      ...results,
      tournament: { ...results.tournament, hashtag: undefined, organizerName: undefined, ruleSummary: '全曲 EX SCORE' },
      songRankings: [
        {
          song: { ...results.songRankings[0]!.song, maxScore: null, aaaThreshold: null },
          entries: [
            {
              ...results.songRankings[0]!.entries[0]!,
              playEnv: null,
              playOption: null,
              rankGrade: null,
              maxDiff: null,
              aaaDiff: null,
              missCount: null,
            },
          ],
        },
      ],
    });
    open();
    await screen.findByText('全曲 EX SCORE');
    expect(screen.queryByText(/主催:/)).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'scar in the earth' }));
    expect(screen.queryByText('MAX 2000')).toBeNull();
    expect(screen.queryByText('AAA 1778')).toBeNull();
    const row = within(screen.getByRole('list')).getByRole('listitem');
    expect(within(row).queryByText('AA')).toBeNull();
    expect(within(row).getByText('MAX —')).toBeTruthy();
    expect(within(row).getByText('AAA —')).toBeTruthy();
    expect(within(row).getByText('BP —')).toBeTruthy();
  });

  it('explains unpublished results and provides back navigation', async () => {
    const user = userEvent.setup();
    client.getResults.mockRejectedValue(new ScoreAttackClientError('api', 'private', 'RESULTS_NOT_PUBLIC', 403));
    const back = vi.fn();
    render(<TournamentResultPage tournamentId="t1" onBack={back} />);
    expect(await screen.findByText('集計結果はまだ公開されていません。主催者の公開後に確認できます。')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'ホームへ戻る' }));
    expect(back).toHaveBeenCalledOnce();
  });

  it('retains loading and network error states', async () => {
    client.getResults.mockReturnValue(new Promise(() => {}));
    const view = open();
    expect(screen.getByRole('status').textContent).toBe('読み込み中…');
    expect(screen.getByRole('button', { name: 'ホームへ戻る' })).toBeTruthy();
    view.unmount();
    client.getResults.mockRejectedValue(new Error('offline'));
    open();
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      '読み込めませんでした。通信を確認して開き直してください。',
    );
  });

  it.each(['no submissions', 'no overall rows', 'no song rows'])('renders an empty card with %s', async (scenario) => {
    const user = userEvent.setup();
    client.getResults.mockResolvedValue({
      ...results,
      tournament: { ...results.tournament, approvedSubmissionCount: scenario === 'no submissions' ? 0 : 2 },
      overallRanking: scenario === 'no overall rows' ? [] : results.overallRanking,
      songRankings: [{ ...results.songRankings[0], entries: [] }],
    });
    open();
    await screen.findByText('FINAL RESULTS');
    if (scenario === 'no song rows') await user.click(screen.getByRole('tab', { name: 'scar in the earth' }));
    expect(screen.getByText('承認済みの提出はまだありません。')).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('copies only the public URL, reports errors, and falls back from sharing to copy', async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(scoreAttackAdminTokenKey('t1'), 'secret');
    open();
    await screen.findByText('FINAL RESULTS');
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await user.click(screen.getByRole('button', { name: '結果ページURLをコピー' }));
    expect(copy.mock.calls[0]?.[0]).toMatch(/\/tournaments\/t1\/results$/);
    expect(copy.mock.calls[0]?.[0]).not.toContain('secret');
    expect(await screen.findByText('URLをコピーしました。')).toBeTruthy();
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    await user.click(screen.getByRole('button', { name: '結果を共有' }));
    expect(copy).toHaveBeenCalledTimes(2);
    copy.mockRejectedValue(new Error('denied'));
    await user.click(screen.getByRole('button', { name: '結果ページURLをコピー' }));
    expect(await screen.findByText('コピーできませんでした。ブラウザーの共有機能をお試しください。')).toBeTruthy();
  });

  it('shares the title, hashtag and public URL and distinguishes cancel from errors', async () => {
    const user = userEvent.setup();
    const share = vi.fn().mockRejectedValue(new DOMException('cancelled', 'AbortError'));
    Object.defineProperty(navigator, 'share', { configurable: true, value: share });
    open();
    await screen.findByText('FINAL RESULTS');
    await user.click(screen.getByRole('button', { name: '結果を共有' }));
    expect(share).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '週末スコアタ杯 #12',
        text: '#IIDX_SA',
        url: expect.stringMatching(/\/tournaments\/t1\/results$/),
      }),
    );
    expect(screen.queryByRole('alert')).toBeNull();
    share.mockRejectedValue(new Error('failed'));
    await user.click(screen.getByRole('button', { name: '結果を共有' }));
    expect(await screen.findByText('共有できませんでした。もう一度お試しください。')).toBeTruthy();
  });
});
