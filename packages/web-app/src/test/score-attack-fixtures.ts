import type { RankingResponse, ScoreAttackTournament, SubmissionRecord } from '@iidx/shared';

export const tournament: ScoreAttackTournament = {
  id: 't1',
  title: '週末スコアタ杯',
  hashtag: 'IIDX_SA',
  startDate: '2026-12-14',
  endDate: '2026-12-20',
  isResultPublic: true,
  isAcceptingSubmissions: true,
  songs: [
    {
      id: 's1',
      title: 'scar in the earth',
      playStyle: 'DP',
      difficulty: 'ANOTHER',
      level: '9',
      ruleType: 'ex_score',
      notes: 1000,
      songOrder: 0,
    },
  ],
};
export const submission: SubmissionRecord = {
  id: 'sub1',
  tournamentId: 't1',
  songId: 's1',
  djName: '2TEN',
  playEnv: 'AC',
  playOption: 'R-RANDOM',
  exScore: 1613,
  missCount: 2,
  pgreat: null,
  great: null,
  bad: null,
  poor: null,
  ocrExScore: 1613,
  ocrMissCount: 2,
  ocrVerified: false,
  isManualEdited: false,
  ocrStatus: 'mismatch',
  status: 'needs_review',
  reviewNote: null,
  reviewedAt: null,
  imageUrl: '/api/sa/images/one',
  submittedAt: '2026-12-17T01:00:00Z',
  updatedAt: '2026-12-17T01:00:00Z',
};
export const results: RankingResponse = {
  tournament: { ...tournament, participantCount: 2, approvedSubmissionCount: 2 },
  overallRanking: ['2TEN', 'RIVAL'].map((djName) => ({
    rank: 1,
    djName,
    playEnv: 'AC',
    playOption: 'R-RANDOM',
    participatedSongs: 1,
    totalExScore: 1613,
    totalNotes: 1000,
    maxDiff: -387,
    diffFromAbove: 0,
    songBreakdown: [{ songId: 's1', exScore: 1613, missCount: 2, rank: 1 }],
  })),
  songRankings: [
    {
      song: { ...tournament.songs[0]!, maxScore: 2000, aaaThreshold: 1778 },
      entries: ['2TEN', 'RIVAL'].map((djName, index) => ({
        rank: 1,
        submissionId: `sub${index}`,
        djName,
        playEnv: 'AC',
        playOption: 'R-RANDOM',
        exScore: 1613,
        missCount: 2,
        maxDiff: -387,
        aaaDiff: -165,
        rankGrade: 'AA',
        diffFromAbove: index === 0 ? null : 0,
        ocrVerified: true,
        updatedAt: submission.updatedAt,
      })),
    },
  ],
};

/** Five players and three charts shared by layout tests and isolated previews. */
const resultPlayers = ['2TEN', 'RIVAL', 'NEON', 'SYUN', 'KAZE'];
const resultScores = [[1812, 1745, 1613, 1490, 1500], [1640, 1608, 1513, 1500, 1612], [1390, 1445, 1589, 1590]];
export const richResults: RankingResponse = {
  tournament: {
    ...results.tournament,
    title: '週末スコアタ杯 #12',
    organizerName: '2TEN',
    participantCount: 5,
    approvedSubmissionCount: 14,
  },
  songRankings: resultScores.map((scores, songIndex) => ({
    song: {
      ...results.songRankings[0]!.song,
      id: `s${songIndex + 1}`,
      title: ['scar in the earth', 'V', 'AA'][songIndex]!,
      difficulty: (['ANOTHER', 'HYPER', 'LEGGENDARIA'] as const)[songIndex]!,
      level: ['9', '10', '12'][songIndex]!,
    },
    entries: scores.map((exScore, playerIndex) => {
      const sorted = [...scores].sort((a, b) => b - a);
      const rank = sorted.indexOf(exScore) + 1;
      return {
        ...results.songRankings[0]!.entries[0]!,
        submissionId: `s${songIndex + 1}-p${playerIndex}`,
        djName: resultPlayers[playerIndex]!,
        playEnv: playerIndex % 2 === 0 ? 'AC' as const : 'INF' as const,
        playOption: playerIndex === 1 ? 'RANDOM' as const : 'R-RANDOM' as const,
        rank,
        exScore,
        maxDiff: exScore - 2000,
        aaaDiff: exScore - 1778,
        rankGrade: exScore >= 1778 ? 'AAA' as const : exScore >= 1556 ? 'AA' as const : 'A' as const,
        missCount: [1, 4, 2, 9, 12][playerIndex]!,
        diffFromAbove: rank === 1 ? null : exScore - sorted[rank - 2]!,
      };
    }).sort((a, b) => a.rank - b.rank),
  })),
  overallRanking: resultPlayers.map((djName, index) => {
    const songBreakdown = resultScores.flatMap((scores, songIndex) => {
      const exScore = scores[index];
      return exScore === undefined ? [] : [{ songId: `s${songIndex + 1}`, exScore, missCount: [1, 4, 2, 9, 12][index]!, rank: [...scores].sort((a, b) => b - a).indexOf(exScore) + 1 }];
    });
    const totalExScore = songBreakdown.reduce((sum, part) => sum + part.exScore, 0);
    return {
      ...results.overallRanking[0]!,
      rank: index + 1,
      djName,
      playEnv: index % 2 === 0 ? 'AC' as const : 'INF' as const,
      playOption: index === 1 ? 'RANDOM' as const : 'R-RANDOM' as const,
      participatedSongs: songBreakdown.length,
      totalNotes: songBreakdown.length * 1000,
      totalExScore,
      maxDiff: totalExScore - songBreakdown.length * 2000,
      diffFromAbove: [null, -44, -83, -135, -1468][index]!,
      songBreakdown,
    };
  }),
};
