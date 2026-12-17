import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TournamentResultPage } from './TournamentResultPage';
import { results } from '../test/score-attack-fixtures';
import { ScoreAttackClientError } from '../services/score-attack-client';
import { scoreAttackAdminTokenKey } from '../utils/score-attack-route';
const client = vi.hoisted(() => ({ getResults: vi.fn() }));
vi.mock('../services/context', () => ({ useAppServices: () => ({ scoreAttackClient: client }) }));
beforeEach(() => {
  sessionStorage.clear();
  vi.resetAllMocks();
  client.getResults.mockResolvedValue(results);
});
afterEach(cleanup);
describe('results', () => {
  it('renders tied ranks and song metrics without credentials', async () => {
    render(<TournamentResultPage tournamentId="t1" onBack={vi.fn()} />);
    await screen.findByText('1位 · 2TEN');
    expect(screen.getByText('1位 · RIVAL')).toBeTruthy();
    expect(client.getResults).toHaveBeenCalledWith('t1', {});
    await userEvent.click(screen.getByRole('tab', { name: 'scar in the earth' }));
    expect(screen.getAllByText('MAX差 -387 / AAA差 -165 / ランク AA')).toHaveLength(2);
    expect(screen.getByText('上位差 0')).toBeTruthy();
  });
  it('sends saved credentials for a private organizer preview and emphasizes miss ranking', async () => {
    sessionStorage.setItem(scoreAttackAdminTokenKey('t1'), 'secret');
    client.getResults.mockResolvedValue({
      ...results,
      tournament: { ...results.tournament, isResultPublic: false },
      songRankings: [
        { ...results.songRankings[0], song: { ...results.songRankings[0]!.song, ruleType: 'miss_count' } },
      ],
    });
    render(<TournamentResultPage tournamentId="t1" onBack={vi.fn()} />);
    await screen.findByText('非公開プレビュー（主催者表示）');
    expect(client.getResults).toHaveBeenCalledWith('t1', { adminToken: 'secret' });
    await userEvent.click(screen.getByRole('tab', { name: 'scar in the earth' }));
    expect(screen.getAllByText('MISS COUNT 2')[0]?.tagName).toBe('H5');
  });
  it('explains unpublished results and provides back navigation', async () => {
    client.getResults.mockRejectedValue(new ScoreAttackClientError('api', 'private', 'RESULTS_NOT_PUBLIC', 403));
    const back = vi.fn();
    render(<TournamentResultPage tournamentId="t1" onBack={back} />);
    expect(await screen.findByText('集計結果はまだ公開されていません。主催者の公開後に確認できます。')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'ホームへ戻る' }));
    expect(back).toHaveBeenCalledOnce();
  });
  it('shows an empty state and copies only the public URL', async () => {
    const user = userEvent.setup();
    client.getResults.mockResolvedValue({
      ...results,
      tournament: { ...results.tournament, approvedSubmissionCount: 0 },
      overallRanking: [],
    });
    render(<TournamentResultPage tournamentId="t1" onBack={vi.fn()} />);
    await screen.findByText('承認済みの提出はまだありません。');
    const copy = vi.spyOn(navigator.clipboard, 'writeText');
    await user.click(screen.getByRole('button', { name: '結果ページURLをコピー' }));
    expect(copy.mock.calls[0]?.[0]).toMatch(/\/tournaments\/t1\/results$/);
  });
});
