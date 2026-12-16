import {
  calculateMaxScore, calculateMaxDiff, calculateAaaThreshold, calculateAaaDiff,
  calculateRankGrade, calculateDiffFromAbove, sha256Text, type RankingResponse,
} from '@iidx/shared';
import type { StoredScoreAttackTournament, StoredSubmission } from './repository.js';

export async function buildResults(tournament: StoredScoreAttackTournament, submissions: StoredSubmission[]): Promise<RankingResponse> {
  const approved = submissions.filter((s): s is StoredSubmission & { exScore: number } => s.status === 'approved' && s.exScore !== null);
  const songs = [...tournament.songs].sort((a, b) => a.songOrder - b.songOrder);
  const ranks = new Map<string, number>();
  const songRankings: RankingResponse['songRankings'] = songs.map((song) => {
    const items = approved.filter((s) => s.songId === song.id)
      .sort((a, b) => (song.ruleType === 'miss_count' ? (a.missCount ?? Infinity) - (b.missCount ?? Infinity) : 0)
        || b.exScore - a.exScore || a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id));
    let rank = 0;
    const entries = items.map((s, index) => {
      const above = items[index - 1];
      const tie = above && s.exScore === above.exScore && (song.ruleType === 'ex_score' || s.missCount === above.missCount);
      if (!tie) rank = index + 1;
      ranks.set(s.id, rank);
      return {
        rank, submissionId: s.id, djName: s.djName, playEnv: s.playEnv, playOption: s.playOption,
        exScore: s.exScore, missCount: s.missCount, maxDiff: calculateMaxDiff(s.exScore, song.notes),
        aaaDiff: calculateAaaDiff(s.exScore, song.notes), rankGrade: calculateRankGrade(s.exScore, song.notes),
        diffFromAbove: song.ruleType === 'ex_score'
          ? calculateDiffFromAbove({ ruleType: 'ex_score', myScore: s.exScore, aboveScore: above?.exScore ?? null })
          : s.missCount === null ? null : calculateDiffFromAbove({ ruleType: 'miss_count', myMiss: s.missCount, aboveMiss: above?.missCount ?? null }),
        ocrVerified: s.ocrVerified, updatedAt: s.updatedAt,
      };
    });
    return {
      song: { id: song.id, chartId: song.chartId ?? null, title: song.title, playStyle: song.playStyle,
        difficulty: song.difficulty, level: song.level, ruleType: song.ruleType, notes: song.notes ?? null,
        maxScore: calculateMaxScore(song.notes), aaaThreshold: calculateAaaThreshold(song.notes) }, entries,
    };
  });
  const grouped = new Map<string, (StoredSubmission & { exScore: number })[]>();
  for (const s of approved) {
    if (!ranks.has(s.id)) continue;
    const group = grouped.get(s.browserId) ?? [];
    group.push(s);
    grouped.set(s.browserId, group);
  }
  const totals = [...grouped].map(([browserId, items]) => {
    items.sort((a, b) => songs.findIndex((song) => song.id === a.songId) - songs.findIndex((song) => song.id === b.songId));
    const latest = [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))[0]!;
    const notes = items.map((s) => songs.find((song) => song.id === s.songId)!.notes);
    return { browserId, items, latest, totalExScore: items.reduce((sum, s) => sum + s.exScore, 0),
      totalNotes: notes.some((n) => n == null) ? null : notes.reduce<number>((sum, n) => sum + n!, 0) };
  }).sort((a, b) => b.totalExScore - a.totalExScore || b.items.length - a.items.length
    || a.latest.updatedAt.localeCompare(b.latest.updatedAt) || a.browserId.localeCompare(b.browserId));
  let overallRank = 0;
  const overallRanking = await Promise.all(totals.map(async (group, index) => {
    const above = totals[index - 1];
    if (!above || above.totalExScore !== group.totalExScore || above.items.length !== group.items.length) overallRank = index + 1;
    const rank = overallRank;
    return { rank, browserIdHash: (await sha256Text(group.browserId)).slice(0, 8),
      djName: group.latest.djName, playEnv: group.latest.playEnv, playOption: group.latest.playOption,
      participatedSongs: group.items.length, totalExScore: group.totalExScore, totalNotes: group.totalNotes,
      maxDiff: calculateMaxDiff(group.totalExScore, group.totalNotes),
      diffFromAbove: calculateDiffFromAbove({ ruleType: 'ex_score', myScore: group.totalExScore, aboveScore: above?.totalExScore ?? null }),
      songBreakdown: group.items.map((s) => ({ songId: s.songId, exScore: s.exScore, missCount: s.missCount, rank: ranks.get(s.id)! })) };
  }));
  const t = tournament.record;
  return { tournament: { id: t.id, title: t.title, hashtag: t.hashtag, startDate: t.startDate, endDate: t.endDate,
    organizerName: t.organizerName ?? '', ruleSummary: t.ruleSummary ?? '', isResultPublic: t.isResultPublic,
    participantCount: totals.length, approvedSubmissionCount: approved.length }, overallRanking, songRankings };
}
