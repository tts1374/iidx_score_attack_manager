import type { ScoreAttackSong, ScoreAttackSettingsUpdateRequest, ScoreAttackAdminSubmissionsRequest, ScoreAttackSubmissionReviewRequest } from '@iidx/shared';
import type { ScoreAttackRepository, ScoreAttackTournamentRecord, StoredScoreAttackTournament, StoredSubmission } from '../src/sa/repository.js';

export class MemoryRepository implements ScoreAttackRepository {
  records = new Map<string, StoredScoreAttackTournament>();
  submissions: StoredSubmission[] = [];
  async createTournamentWithSongs(record: ScoreAttackTournamentRecord, songs: ScoreAttackSong[]) {
    if (this.records.has(record.id)) return false;
    this.records.set(record.id, structuredClone({ record, songs }));
    return true;
  }
  async getTournamentById(id: string) { return this.records.get(id) ?? null; }
  async updateTournamentSettings(id: string, patch: ScoreAttackSettingsUpdateRequest, updatedAt: string) {
    const stored = this.records.get(id);
    if (!stored) return null;
    Object.assign(stored.record, patch, { updatedAt });
    return stored;
  }
  async getSongNotesById(id: string) {
    return [...this.records.values()].flatMap((t) => t.songs).find((s) => s.id === id)?.notes ?? null;
  }
  async getSubmissionByUniqueKey(tid: string, sid: string, browserId: string) {
    return this.submissions.find((s) => s.tournamentId === tid && s.songId === sid && s.browserId === browserId) ?? null;
  }
  async upsertSubmission(record: StoredSubmission) {
    const previous = await this.getSubmissionByUniqueKey(record.tournamentId, record.songId, record.browserId);
    const submission = { ...record, id: previous?.id ?? record.id, submittedAt: previous?.submittedAt ?? record.submittedAt, reviewNote: null, reviewedAt: null };
    this.submissions = this.submissions.filter((s) => s !== previous).concat(submission);
    return { submission, isUpdated: Boolean(previous), previousImageKey: previous?.imageKey ?? null };
  }
  async listSubmissionsForAdmin(tid: string, filters: ScoreAttackAdminSubmissionsRequest) {
    const all = this.submissions.filter((s) => s.tournamentId === tid);
    return { counts: { total: all.length, approved: all.filter((s) => s.status === 'approved').length,
      needsReview: all.filter((s) => s.status === 'needs_review').length, rejected: all.filter((s) => s.status === 'rejected').length },
    items: all.filter((s) => (!filters.status || s.status === filters.status) && (!filters.songId || s.songId === filters.songId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
  }
  async getSubmissionById(tid: string, id: string) { return this.submissions.find((s) => s.tournamentId === tid && s.id === id) ?? null; }
  async reviewSubmission(tid: string, id: string, patch: ScoreAttackSubmissionReviewRequest, reviewedAt: string) {
    const s = await this.getSubmissionById(tid, id);
    if (!s) return null;
    if ((patch.exScore !== undefined && patch.exScore !== s.exScore) || (patch.missCount !== undefined && patch.missCount !== s.missCount)) s.ocrVerified = false;
    Object.assign(s, patch, { reviewedAt, reviewNote: patch.reviewNote ?? null });
    return s;
  }
  async listApprovedSubmissionsForResults(tid: string) { return this.submissions.filter((s) => s.tournamentId === tid && s.status === 'approved'); }
}
