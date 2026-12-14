import { describe, expect, it, vi } from 'vitest';
import type { RankingResponse, ScoreAttackTournament, SubmissionRecord } from '@iidx/shared';
import { FetchScoreAttackClient, ScoreAttackClientError } from './score-attack-client';

const tournament: ScoreAttackTournament = {
  id: 't1', title: 'Cup', hashtag: 'cup', startDate: '2026-01-01', endDate: '2026-12-31',
  isAcceptingSubmissions: true, isResultPublic: false,
  songs: [{ id: 's1', songOrder: 0, title: 'Song', playStyle: 'SP', difficulty: 'ANOTHER', level: '12', ruleType: 'ex_score', notes: null }],
};
const submission: SubmissionRecord = {
  id: 'sub1', tournamentId: 't1', songId: 's1', djName: 'DJ', playEnv: null, playOption: null,
  exScore: 100, missCount: null, pgreat: null, great: null, bad: null, poor: null,
  ocrExScore: null, ocrMissCount: null, ocrVerified: false, isManualEdited: true, ocrStatus: 'manual',
  status: 'needs_review', reviewNote: null, reviewedAt: null, imageUrl: '/api/sa/images/t1/sub1.webp',
  submittedAt: '2026-01-01', updatedAt: '2026-01-01',
};
const ranking: RankingResponse = {
  tournament: { ...tournament, participantCount: 1, approvedSubmissionCount: 1 },
  overallRanking: [{ rank: 1, djName: 'DJ', playEnv: null, playOption: null, participatedSongs: 1,
    totalExScore: 100, totalNotes: null, maxDiff: null, diffFromAbove: null,
    songBreakdown: [{ songId: 's1', exScore: 100, missCount: null, rank: 1 }] }],
  songRankings: [{ song: { ...tournament.songs[0]!, maxScore: null, aaaThreshold: null },
    entries: [{ rank: 1, submissionId: 'sub1', djName: 'DJ', playEnv: null, playOption: null,
      exScore: 100, missCount: null, maxDiff: null, aaaDiff: null, rankGrade: null,
      diffFromAbove: null, ocrVerified: false, updatedAt: '2026-01-01' }] }],
};
const config = { apiBaseUrl: 'https://api.example.test/', source: 'env' as const };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
function setup(body: unknown, status = 200) {
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => response(body, status));
  return { client: new FetchScoreAttackClient(config, fetchImpl), fetchImpl };
}
const image = new Blob(['image'], { type: 'image/webp' });

describe('Score Attack client', () => {
  it('shares the configured API base and supports disabled environments', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const client = new FetchScoreAttackClient({ apiBaseUrl: null, source: 'disabled' }, fetchImpl);
    expect(client.isAvailable()).toBe(false);
    await expect(client.getTournament('t')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(setup({}).client.isAvailable()).toBe(true);
  });

  it('creates and reads tournaments with JSON, encoded ids and no-store reads', async () => {
    const created = { tournament, adminToken: 'token', adminUrl: '/tournaments/t1/admin#token=token' };
    const { client, fetchImpl } = setup(created, 201);
    const request = { ...tournament, songs: tournament.songs };
    expect(await client.createTournament(request)).toEqual(created);
    expect(String(fetchImpl.mock.calls[0]![0])).toBe('https://api.example.test/api/sa/tournaments');
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: JSON.stringify(request), headers: { 'Content-Type': 'application/json' } });
    fetchImpl.mockResolvedValueOnce(response({ tournament }));
    expect(await client.getTournament('a/b')).toEqual({ tournament });
    expect(String(fetchImpl.mock.calls[1]![0])).toContain('/tournaments/a%2Fb');
    expect(fetchImpl.mock.calls[1]![1]).toMatchObject({ cache: 'no-store' });
  });

  it.each([422, 429])('returns manual fallback at HTTP %i without throwing', async (status) => {
    const body = { ocrStatus: status === 429 ? 'rate_limited' : 'failed', verified: false,
      fallbackToManual: true, error: { code: status === 429 ? 'OCR_RATE_LIMITED' : 'OCR_FAILED', message: 'Try manual input.' } };
    const { client, fetchImpl } = setup(body, status);
    expect(await client.requestOcr('browser', { image, songId: 's1', notes: 100 })).toEqual(body);
    const init = fetchImpl.mock.calls[0]![1]!;
    expect(String(fetchImpl.mock.calls[0]![0])).toBe('https://api.example.test/api/sa/ocr');
    expect(init.headers).toEqual({ 'X-Browser-Id': 'browser' });
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    expect(form.get('notes')).toBe('100');
    expect(form.get('songId')).toBe('s1');
    expect((form.get('image') as File).type).toBe('image/webp');
  });

  it('accepts verified/mismatch read results and omits absent form fields', async () => {
    const body = { ocrStatus: 'mismatch', verified: false,
      extracted: { exScore: null, missCount: 0, judge: { pgreat: null, great: null, bad: 0, poor: 0 },
        detectedSide: 'UNKNOWN', detectedEnv: 'UNKNOWN', confidence: 'low' },
      checks: { exScoreFormulaMatch: false, missCountFormulaMatch: true, withinNotesLimit: true } };
    const { client, fetchImpl } = setup(body);
    expect(await client.requestOcr('browser', { image })).toEqual(body);
    expect([...(fetchImpl.mock.calls[0]![1]!.body as FormData).keys()]).toEqual(['image']);
    fetchImpl.mockResolvedValueOnce(response({ ...body, ocrStatus: 'verified', verified: true, ocrToken: 'signed' }));
    expect(await client.requestOcr('browser', { image })).toMatchObject({ verified: true, ocrToken: 'signed' });
  });

  it('submits an image and JSON payload and preserves update metadata', async () => {
    const body = { submission: { ...submission, isUpdated: true }, sharePayload: { hashtag: 'cup', songTitle: 'Song', scoreText: '100', resultUrl: '/tournaments/t1/results' } };
    const { client, fetchImpl } = setup(body);
    const payload = { songId: 's1', djName: 'DJ', exScore: 100, isManualEdited: true, ocrStatus: 'manual' as const };
    expect(await client.submitScore('t1', 'browser', { image, payload })).toEqual(body);
    const init = fetchImpl.mock.calls[0]![1]!;
    expect(String(fetchImpl.mock.calls[0]![0]).endsWith('/tournaments/t1/submissions')).toBe(true);
    expect(init).toMatchObject({ method: 'POST', headers: { 'X-Browser-Id': 'browser' } });
    expect((init.body as FormData).get('payload')).toBe(JSON.stringify(payload));
  });

  it('reads complete rankings with an optional admin token', async () => {
    const { client, fetchImpl } = setup(ranking);
    expect(await client.getResults('t1')).toEqual(ranking);
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ cache: 'no-store', headers: {} });
    await client.getResults('t1', { adminToken: 'admin' });
    expect(fetchImpl.mock.calls[1]![1]).toMatchObject({ headers: { 'X-Admin-Token': 'admin' } });
    expect(String(fetchImpl.mock.calls[1]![0]).endsWith('/tournaments/t1/results')).toBe(true);
  });

  it('lists filtered admin submissions and patches review/settings', async () => {
    const body = { counts: { total: 1, approved: 0, needsReview: 1, rejected: 0 }, items: [submission] };
    const { client, fetchImpl } = setup(body);
    expect(await client.listAdminSubmissions('t1', 'admin', { status: 'needs_review', songId: 'song & id' })).toEqual(body);
    const url = new URL(String(fetchImpl.mock.calls[0]![0]));
    expect(url.pathname).toBe('/api/sa/tournaments/t1/admin/submissions');
    expect(url.searchParams.get('songId')).toBe('song & id');
    expect(url.searchParams.get('status')).toBe('needs_review');
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ cache: 'no-store', headers: { 'X-Admin-Token': 'admin' } });
    fetchImpl.mockResolvedValueOnce(response({ submission }));
    expect(await client.reviewSubmission('t1', 'sub/1', 'admin', { status: 'approved', exScore: 100 })).toEqual({ submission });
    expect(String(fetchImpl.mock.calls[1]![0]).endsWith('/admin/submissions/sub%2F1')).toBe(true);
    expect(fetchImpl.mock.calls[1]![1]).toMatchObject({ method: 'PATCH', headers: { 'X-Admin-Token': 'admin', 'Content-Type': 'application/json' }, body: '{"status":"approved","exScore":100}' });
    fetchImpl.mockResolvedValueOnce(response({ tournament }));
    expect(await client.updateAdminSettings('t1', 'admin', { isResultPublic: true })).toEqual({ tournament });
    expect(String(fetchImpl.mock.calls[2]![0]).endsWith('/admin/settings')).toBe(true);
    expect(fetchImpl.mock.calls[2]![1]).toMatchObject({ method: 'PATCH', body: '{"isResultPublic":true}' });
  });

  it.each([[404, 'IMAGE_EXPIRED'], [403, 'FORBIDDEN']] as const)('preserves image error %i %s', async (status, code) => {
    const { client } = setup({ error: { code, message: 'Unavailable', details: { field: 'image' } } }, status);
    await expect(client.fetchEvidenceImage('/api/sa/images/t1/x.webp', 'admin')).rejects.toMatchObject({ kind: 'api', status, code, details: { field: 'image' } });
  });

  it('resolves evidence paths to the API origin and prohibits redirects', async () => {
    const { client, fetchImpl } = setup(null);
    fetchImpl.mockImplementation(async () => new Response('bytes', { headers: { 'Content-Type': 'image/webp' } }));
    expect((await client.fetchEvidenceImage('/api/sa/images/t1/x.webp', 'admin')).type).toBe('image/webp');
    expect(String(fetchImpl.mock.calls[0]![0])).toBe('https://api.example.test/api/sa/images/t1/x.webp');
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ cache: 'no-store', redirect: 'error', headers: { 'X-Admin-Token': 'admin' } });
    await client.fetchEvidenceImage('https://api.example.test/api/sa/images/t1/x.webp', 'admin');
  });

  it.each(['https://evil.test/api/sa/images/x', '//evil.test/api/sa/images/x', '/api/sa/images/../admin',
    'javascript:alert(1)', 'https://user:pass@api.example.test/api/sa/images/x', '/api/sa/images-other/x'])('rejects unsafe evidence URL %s before sending a token', async (url) => {
    const { client, fetchImpl } = setup(null);
    await expect(client.fetchEvidenceImage(url, 'admin')).rejects.toMatchObject({ kind: 'invalid_response' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('requires a nonempty admin token', async () => {
    const { client, fetchImpl } = setup(null);
    await expect(client.fetchEvidenceImage('/api/sa/images/x', '')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('distinguishes API, network, JSON and shape failures', async () => {
    const { client, fetchImpl } = setup({ error: { code: 'RESULTS_NOT_PUBLIC', message: 'Private' } }, 403);
    await expect(client.getResults('t')).rejects.toMatchObject({ kind: 'api', code: 'RESULTS_NOT_PUBLIC', status: 403 });
    fetchImpl.mockRejectedValueOnce(new Error('network secret'));
    await expect(client.getTournament('t')).rejects.toMatchObject({ kind: 'network' });
    fetchImpl.mockResolvedValueOnce(new Response('not JSON'));
    await expect(client.getTournament('t')).rejects.toMatchObject({ kind: 'invalid_response' });
    fetchImpl.mockResolvedValueOnce(response({ tournament: { ...tournament, songs: [{}] } }));
    await expect(client.getTournament('t')).rejects.toBeInstanceOf(ScoreAttackClientError);
    fetchImpl.mockResolvedValueOnce(response({ ...ranking, overallRanking: [{}] }));
    await expect(client.getResults('t')).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('does not accept malformed or unrelated error responses as manual fallback', async () => {
    const { client } = setup({ ocrStatus: 'failed', verified: false, fallbackToManual: true, error: { code: 'bogus' } }, 422);
    await expect(client.requestOcr('browser', { image })).rejects.toMatchObject({ kind: 'api', status: 422 });
  });
});
