import type { AppDatabase } from '@iidx/db';
import type { ScoreAttackSongInput } from '@iidx/shared';
import { buildCreateTournamentInput, resolveSelectedChartOption, type CreateTournamentDraft } from '../pages/create-tournament-draft';
import { ScoreAttackClientError, type ScoreAttackClient } from './score-attack-client';
import { writeScoreAttackAdminToken } from '../utils/score-attack-route';

/** API success precedes local persistence, so failed requests never create local online entries. */
export async function createOnlineTournament(
  draft: CreateTournamentDraft,
  client: Pick<ScoreAttackClient, 'isAvailable' | 'createTournament'>,
  appDb: Pick<AppDatabase, 'createTournament'>,
) {
  if (!client.isAvailable()) throw new ScoreAttackClientError('unavailable', 'Online creation unavailable.');
  const songs: ScoreAttackSongInput[] = draft.rows.map((row) => {
    const chart = resolveSelectedChartOption(row);
    if (!chart || !row.selectedSong) throw new ScoreAttackClientError('api', 'A chart is required.', 'VALIDATION_ERROR');
    return {
      chartId: chart.chartId, title: row.selectedSong.title, playStyle: row.playStyle,
      difficulty: chart.difficulty as ScoreAttackSongInput['difficulty'], level: chart.level,
      ruleType: row.ruleType ?? 'ex_score', notes: chart.notes ?? null,
    };
  });
  const response = await client.createTournament({
    id: draft.tournamentUuid, title: draft.name.trim(), hashtag: buildCreateTournamentInput(draft, []).hashtag,
    organizerName: (draft.organizerName ?? '').trim(), ruleSummary: (draft.ruleSummary ?? '').trim(),
    startDate: draft.startDate, endDate: draft.endDate, songs,
  });
  const chartMetas = songs.map((song) => {
    const remote = response.tournament.songs.find((entry) => entry.chartId === song.chartId);
    if (!remote) throw new ScoreAttackClientError('invalid_response', 'Created chart metadata is missing.');
    return { chartId: song.chartId!, remoteSongId: remote.id, ruleType: remote.ruleType, notes: remote.notes ?? null };
  });
  const tournamentUuid = await appDb.createTournament({
    ...buildCreateTournamentInput(draft, songs.map((song) => song.chartId!)),
    remoteTournamentId: response.tournament.id, adminToken: response.adminToken, chartMetas,
  });
  writeScoreAttackAdminToken(response.tournament.id, response.adminToken);
  return { tournamentUuid, remoteTournamentId: response.tournament.id, adminToken: response.adminToken };
}
