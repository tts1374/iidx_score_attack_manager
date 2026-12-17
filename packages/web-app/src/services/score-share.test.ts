import { describe, expect, it } from 'vitest';
import type { TournamentDetailChart } from '@iidx/db';
import { buildScoreShareText } from './score-share';
import type { SavedScoreDraft } from './score-draft';

describe('online score share text', () => {
  it('formats multiple charts and omits unavailable MAX/AAA and BP values', () => {
    const charts = [
      { chartId: 1, title: 'AA', playStyle: 'SP', difficulty: 'ANOTHER', level: '12', notes: 1000 },
      { chartId: 2, title: 'B', playStyle: 'DP', difficulty: 'HYPER', level: '9' },
    ] as TournamentDetailChart[];
    const drafts = { 1: { draft: { payload: { exScore: 1778, missCount: 0 } } },
      2: { draft: { payload: { exScore: 1000, missCount: null } } } } as unknown as Record<number, SavedScoreDraft>;
    const text = buildScoreShareText('#IIDX', charts, drafts, '結果ページ: https://example.test/tournaments/1/results');
    expect(text).toBe('#IIDX\n\nAA [SPA ☆12]\nEX SCORE: 1778 (MAX-222 / AAA+0) / BP: 0\n\nB [DPH ☆9]\nEX SCORE: 1000\n\n結果ページ: https://example.test/tournaments/1/results');
  });
});
