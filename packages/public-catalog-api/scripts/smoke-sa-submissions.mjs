import assert from 'node:assert/strict';

// Run against wrangler dev --local with migrations 0001-0003 and EVIDENCE_BUCKET.
// Uses only synthetic scores/images and never calls the OCR provider.
const baseUrl = process.argv[2] ?? 'http://127.0.0.1:8797';
assert(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(baseUrl).hostname), 'Local smoke only');
const origin = 'http://localhost:4173';
const browserId = crypto.randomUUID();
const image = new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80]);
const request = async (path, method = 'GET', body, extra = {}, expected = 200) => {
  const response = await fetch(new URL(path, baseUrl), { method, headers: { Origin: origin, ...extra }, ...(body === undefined ? {} : { body }) });
  assert.equal(response.status, expected, `${method} ${path}: ${response.status}`);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  return response;
};
const json = { 'Content-Type': 'application/json' };
const created = await (await request('/api/sa/tournaments', 'POST', JSON.stringify({
  title: 'Local PR-7 smoke', hashtag: 'LOCAL_SMOKE', startDate: '2026-01-01', endDate: '2026-12-31',
  songs: [
    { title: 'EX smoke', playStyle: 'SP', difficulty: 'ANOTHER', level: '12', ruleType: 'ex_score', notes: 2000 },
    { title: 'BP smoke', playStyle: 'DP', difficulty: 'HYPER', level: '10', ruleType: 'miss_count', notes: 1000 },
  ],
}), json, 201)).json();
const tournament = created.tournament;
const base = `/api/sa/tournaments/${tournament.id}`;
const admin = { 'X-Admin-Token': created.adminToken };
const submit = async (songId, exScore, expected = 201) => {
  const form = new FormData();
  form.set('image', new Blob([image], { type: 'image/webp' }), 'result.webp');
  form.set('payload', JSON.stringify({ songId, djName: 'SMOKE', exScore, missCount: 5, isManualEdited: true, ocrStatus: 'manual' }));
  return (await request(`${base}/submissions`, 'POST', form, { 'X-Browser-Id': browserId }, expected)).json();
};
const ex = await submit(tournament.songs[0].id, 3512);
const bp = await submit(tournament.songs[1].id, 1800);
assert.equal(ex.submission.status, 'needs_review');
assert.equal(ex.sharePayload.scoreText, 'EX SCORE 3512 (MAX-488 / AAA-44)');
assert.equal(bp.submission.status, 'needs_review');
assert.equal((await (await request(`${base}/results`, 'GET', undefined, {}, 403)).json()).error.code, 'RESULTS_NOT_PUBLIC');
const list = await (await request(`${base}/admin/submissions`, 'GET', undefined, admin)).json();
assert.deepEqual(list.counts, { total: 2, approved: 0, needsReview: 2, rejected: 0 });
// Organizer evidence URLs follow the specified key, which embeds browserId.
// Identity must not appear as a separate DTO field; public results omit it entirely.
assert(!/"browserId"|"browser_id"|"imageKey"/.test(JSON.stringify(list)));
const imageResponse = await request(ex.submission.imageUrl, 'GET', undefined, admin);
assert.deepEqual(new Uint8Array(await imageResponse.arrayBuffer()), image);
await request(ex.submission.imageUrl, 'GET', undefined, {}, 403);
for (const item of [ex, bp]) {
  const reviewed = await (await request(`${base}/admin/submissions/${item.submission.id}`, 'PATCH', JSON.stringify({ status: 'approved', reviewNote: 'local smoke' }), { ...json, ...admin })).json();
  assert.equal(reviewed.submission.status, 'approved');
  assert(reviewed.submission.reviewedAt);
}
const preview = await (await request(`${base}/results`, 'GET', undefined, admin)).json();
assert.equal(preview.overallRanking[0].participatedSongs, 2);
await request(`${base}/admin/settings`, 'PATCH', JSON.stringify({ isResultPublic: true }), { ...json, ...admin });
const results = await (await request(`${base}/results`)).json();
assert.equal(results.tournament.participantCount, 1);
assert.equal(results.tournament.approvedSubmissionCount, 2);
assert.equal(results.overallRanking[0].totalExScore, 5312);
assert.equal(results.overallRanking[0].maxDiff, -688);
assert.equal(results.songRankings[0].entries[0].exScore, 3512);
assert.equal(results.songRankings[1].entries[0].missCount, 5);
const serialized = JSON.stringify(results);
assert(!serialized.includes(browserId));
assert(!/imageUrl|imageKey|browser_id|adminTokenHash/.test(serialized));
const replacement = await submit(tournament.songs[0].id, 3500, 200);
assert.equal(replacement.submission.id, ex.submission.id);
assert.equal(replacement.submission.isUpdated, true);
assert.notEqual(replacement.submission.imageUrl, ex.submission.imageUrl);
await request(replacement.submission.imageUrl, 'GET', undefined, admin);
const after = await (await request(`${base}/admin/submissions`, 'GET', undefined, admin)).json();
assert.deepEqual(after.counts, { total: 2, approved: 1, needsReview: 1, rejected: 0 });
const old = list.items.find((s) => s.id === ex.submission.id);
const updated = after.items.find((s) => s.id === ex.submission.id);
assert.equal(updated.submittedAt, old.submittedAt);
assert.equal(updated.reviewedAt, null);
assert.equal(updated.reviewNote, null);
let removed = false;
for (let attempt = 0; attempt < 20; attempt += 1) {
  const response = await fetch(new URL(ex.submission.imageUrl, baseUrl), { headers: { Origin: origin, ...admin } });
  if (response.status === 404) {
    assert.equal((await response.json()).error.code, 'IMAGE_EXPIRED');
    removed = true;
    break;
  }
  await response.arrayBuffer();
  await new Promise((resolve) => setTimeout(resolve, 100));
}
assert(removed, 'Old R2 object must be deleted by waitUntil');
console.log('PASS: local D1/R2 tournament -> manual EX/BP submissions -> private 403 -> admin list/image 200 + unauthenticated image 403 -> approval -> preview/public rankings -> UPSERT preserving ID/time -> old image 404 IMAGE_EXPIRED.');
