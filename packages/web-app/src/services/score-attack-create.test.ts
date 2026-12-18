import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOnlineTournament } from './score-attack-create';
import { createInitialTournamentDraft } from '../pages/create-tournament-draft';
import type { ScoreAttackTournamentCreateResponse } from '@iidx/shared';
import { readScoreAttackAdminToken } from '../utils/score-attack-route';

beforeEach(() => { sessionStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); sessionStorage.clear(); });

function setup() {
  const draft = createInitialTournamentDraft('2026-12-14');
  Object.assign(draft, { name: ' Online ', hashtag: '#ONLINE', onlineEnabled: true, organizerName: ' Host ', ruleSummary: ' Rules ' });
  draft.rows[0] = { ...draft.rows[0]!, selectedSong: { musicId: 1, title: 'Song', version: '31' }, selectedChartId: 101,
    ruleType: 'miss_count', chartOptions: [{ chartId: 101, musicId: 1, playStyle: 'SP', difficulty: 'HYPER', level: '10', isActive: 1, notes: 1234 }] };
  const response: ScoreAttackTournamentCreateResponse = {
    tournament: { id: 'remote', title: 'Online', hashtag: 'ONLINE', startDate: draft.startDate, endDate: draft.endDate,
      isAcceptingSubmissions: true, isResultPublic: false,
      songs: [{ id: 'remote-song', chartId: 101, title: 'Song', playStyle: 'SP', difficulty: 'HYPER', level: '10', notes: 1234, ruleType: 'miss_count', songOrder: 0 }] },
    adminToken: 'synthetic-token', adminUrl: '/ignored-server-link',
  };
  const client = { isAvailable: vi.fn(() => true), createTournament: vi.fn(async () => response) };
  const appDb = { createTournament: vi.fn(async () => draft.tournamentUuid) };
  return { draft, response, client, appDb };
}

describe('online tournament creation', () => {
  it('sends chart notes and rules, then saves returned IDs and token in v5 columns', async () => {
    const { draft, client, appDb, response } = setup();
    const result = await createOnlineTournament(draft, client, appDb);
    expect(client.createTournament).toHaveBeenCalledWith({ id: draft.tournamentUuid, title: 'Online', hashtag: 'ONLINE',
      organizerName: 'Host', ruleSummary: 'Rules', startDate: draft.startDate, endDate: draft.endDate,
      songs: [{ chartId: 101, title: 'Song', playStyle: 'SP', difficulty: 'HYPER', level: '10', ruleType: 'miss_count', notes: 1234 }] });
    expect(appDb.createTournament).toHaveBeenCalledWith(expect.objectContaining({ remoteTournamentId: 'remote', adminToken: response.adminToken,
      chartMetas: [{ chartId: 101, remoteSongId: 'remote-song', ruleType: 'miss_count', notes: 1234 }] }));
    expect(client.createTournament.mock.invocationCallOrder[0]).toBeLessThan(appDb.createTournament.mock.invocationCallOrder[0]!);
    expect(result).toEqual({ tournamentUuid: draft.tournamentUuid, remoteTournamentId: 'remote', adminToken: 'synthetic-token' });
    expect(readScoreAttackAdminToken('remote')).toBe(response.adminToken);
  });

  it('still creates the tournament when session storage is unavailable', async () => {
    const { draft, client, appDb } = setup();
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage blocked'); });
    await expect(createOnlineTournament(draft, client, appDb)).resolves.toMatchObject({ tournamentUuid: draft.tournamentUuid });
    expect(appDb.createTournament).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(readScoreAttackAdminToken('remote')).toBeNull();
  });

  it('does not save the session token if local persistence fails', async () => {
    const { draft, client, appDb } = setup();
    appDb.createTournament.mockRejectedValue(new Error('database failed'));
    await expect(createOnlineTournament(draft, client, appDb)).rejects.toThrow('database failed');
    expect(readScoreAttackAdminToken('remote')).toBeNull();
  });

  it('does not save locally when the API fails or is unavailable', async () => {
    const { draft, client, appDb } = setup();
    client.createTournament.mockRejectedValue(new Error('offline'));
    await expect(createOnlineTournament(draft, client, appDb)).rejects.toThrow('offline');
    expect(appDb.createTournament).not.toHaveBeenCalled();
    client.isAvailable.mockReturnValue(false);
    await expect(createOnlineTournament(draft, client, appDb)).rejects.toMatchObject({ kind: 'unavailable' });
    expect(client.createTournament).toHaveBeenCalledTimes(1);
  });

  it('rejects missing returned chart metadata instead of assigning another song', async () => {
    const { draft, client, appDb, response } = setup();
    response.tournament.songs[0]!.chartId = 999;
    await expect(createOnlineTournament(draft, client, appDb)).rejects.toMatchObject({ kind: 'invalid_response' });
    expect(appDb.createTournament).not.toHaveBeenCalled();
  });
});
