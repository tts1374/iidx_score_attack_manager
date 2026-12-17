import { calculateMaxDiff, calculateAaaDiff, normalizeHashtag } from '@iidx/shared';
import type { TournamentDetailChart } from '@iidx/db';
import type { SavedScoreDraft } from './score-draft';

const difficultyShort: Record<string, string> = { BEGINNER: 'B', NORMAL: 'N', HYPER: 'H', ANOTHER: 'A', LEGGENDARIA: 'L' };

export function buildScoreShareText(
  hashtag: string,
  charts: TournamentDetailChart[],
  drafts: Record<number, SavedScoreDraft>,
  resultLine: string,
): string {
  const songs = charts.map(chart => {
    const header = `${chart.title} [${chart.playStyle}${difficultyShort[chart.difficulty] ?? chart.difficulty} ☆${chart.level}]`;
    const payload = drafts[chart.chartId]?.draft.payload;
    if (!payload || payload.exScore === null) return header;
    const max = calculateMaxDiff(payload.exScore, chart.notes);
    const aaa = calculateAaaDiff(payload.exScore, chart.notes);
    const refs = max == null || aaa == null ? '' : ` (MAX${max > 0 ? '+' : max === 0 ? '-' : ''}${max} / AAA${aaa >= 0 ? '+' : ''}${aaa})`;
    return `${header}\nEX SCORE: ${payload.exScore}${refs}${payload.missCount == null ? '' : ` / BP: ${payload.missCount}`}`;
  });
  return [`#${normalizeHashtag(hashtag) || 'IIDX'}`, ...songs, resultLine].join('\n\n');
}
