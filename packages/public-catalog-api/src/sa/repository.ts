import {
  sha256Text,
  type ScoreAttackSettingsUpdateRequest,
  type ScoreAttackSong,
  type ScoreAttackTournament,
  type SubmissionRecord,
  type ScoreAttackSubmissionReviewRequest,
  type ScoreAttackAdminSubmissionsRequest,
  type ScoreAttackAdminSubmissionsResponse,
} from '@iidx/shared';

export interface ScoreAttackTournamentRecord extends Omit<ScoreAttackTournament, 'songs'> {
  adminTokenHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredScoreAttackTournament {
  record: ScoreAttackTournamentRecord;
  songs: ScoreAttackSong[];
}

export interface ScoreAttackRepository {
  /** False means the tournament ID already exists; the batch inserts nothing. */
  createTournamentWithSongs(record: ScoreAttackTournamentRecord, songs: ScoreAttackSong[]): Promise<boolean>;
  getTournamentById(id: string): Promise<StoredScoreAttackTournament | null>;
  updateTournamentSettings(id: string, patch: ScoreAttackSettingsUpdateRequest, updatedAt: string): Promise<StoredScoreAttackTournament | null>;
  getSongNotesById(songId: string): Promise<number | null>;
  getSubmissionByUniqueKey(tournamentId: string, songId: string, browserId: string): Promise<StoredSubmission | null>;
  upsertSubmission(record: StoredSubmission): Promise<SubmissionUpsertResult>;
  listSubmissionsForAdmin(tournamentId: string, filters: ScoreAttackAdminSubmissionsRequest): Promise<{ counts: ScoreAttackAdminSubmissionsResponse['counts']; items: StoredSubmission[] }>;
  getSubmissionById(tournamentId: string, submissionId: string): Promise<StoredSubmission | null>;
  reviewSubmission(tournamentId: string, submissionId: string, patch: ScoreAttackSubmissionReviewRequest, reviewedAt: string): Promise<StoredSubmission | null>;
  listApprovedSubmissionsForResults(tournamentId: string): Promise<StoredSubmission[]>;
}

export interface StoredSubmission extends Omit<SubmissionRecord, 'imageUrl'> {
  browserId: string;
  imageKey: string | null;
  imageSha256: string | null;
}

export interface SubmissionUpsertResult {
  submission: StoredSubmission;
  isUpdated: boolean;
  previousImageKey: string | null;
}

const submissionColumns = {
  id: 'id', tournamentId: 'tournament_id', songId: 'song_id', browserId: 'browser_id',
  djName: 'dj_name', playEnv: 'play_env', playOption: 'play_option', exScore: 'ex_score',
  missCount: 'miss_count', pgreat: 'pgreat', great: 'great', bad: 'bad', poor: 'poor',
  ocrExScore: 'ocr_ex_score', ocrMissCount: 'ocr_miss_count', ocrVerified: 'ocr_verified',
  isManualEdited: 'is_manual_edited', ocrStatus: 'ocr_status', status: 'status', reviewNote: 'review_note',
  reviewedAt: 'reviewed_at', imageKey: 'image_key', imageSha256: 'image_sha256',
  submittedAt: 'submitted_at', updatedAt: 'updated_at',
} as const satisfies Record<keyof StoredSubmission, string>;
const submissionSelect = Object.entries(submissionColumns).map(([key, column]) => `${column} AS ${key}`).join(', ');
type SubmissionRow = Omit<StoredSubmission, 'ocrVerified' | 'isManualEdited'> & { ocrVerified: number; isManualEdited: number };
function fromSubmissionRow(row: SubmissionRow): StoredSubmission {
  return { ...row, ocrVerified: row.ocrVerified === 1, isManualEdited: row.isManualEdited === 1 };
}

/** Explicit DTO allowlist excludes browser identity and internal storage metadata. */
export function toSubmission(s: StoredSubmission): SubmissionRecord {
  return {
    id: s.id, tournamentId: s.tournamentId, songId: s.songId, djName: s.djName,
    playEnv: s.playEnv, playOption: s.playOption, exScore: s.exScore, missCount: s.missCount,
    pgreat: s.pgreat, great: s.great, bad: s.bad, poor: s.poor,
    ocrExScore: s.ocrExScore, ocrMissCount: s.ocrMissCount, ocrVerified: s.ocrVerified,
    isManualEdited: s.isManualEdited, ocrStatus: s.ocrStatus, status: s.status,
    reviewNote: s.reviewNote, reviewedAt: s.reviewedAt,
    imageUrl: s.imageKey ? `/api/sa/images/${s.imageKey}` : null,
    submittedAt: s.submittedAt, updatedAt: s.updatedAt,
  };
}

interface TournamentRow {
  id: string;
  title: string;
  hashtag: string;
  organizer_name: string;
  rule_summary: string;
  start_date: string;
  end_date: string;
  admin_token_hash: string;
  is_accepting_submissions: number;
  is_result_public: number;
  created_at: string;
  updated_at: string;
}

interface SongRow {
  id: string;
  chart_id: number | null;
  song_order: number;
  title: string;
  play_style: ScoreAttackSong['playStyle'];
  difficulty: ScoreAttackSong['difficulty'];
  level: string;
  rule_type: ScoreAttackSong['ruleType'];
  notes: number | null;
}

/** Explicit DTO allowlist: never spread the credential-bearing record. */
export function toScoreAttackTournament({ record, songs }: StoredScoreAttackTournament): ScoreAttackTournament {
  return {
    id: record.id,
    title: record.title,
    hashtag: record.hashtag,
    organizerName: record.organizerName ?? '',
    ruleSummary: record.ruleSummary ?? '',
    startDate: record.startDate,
    endDate: record.endDate,
    isAcceptingSubmissions: record.isAcceptingSubmissions,
    isResultPublic: record.isResultPublic,
    songs: songs.map((song) => ({
      id: song.id, songOrder: song.songOrder, chartId: song.chartId ?? null,
      title: song.title, playStyle: song.playStyle, difficulty: song.difficulty,
      level: song.level, ruleType: song.ruleType, notes: song.notes ?? null,
    })),
  };
}

export async function verifyAdminToken(providedToken: string, expectedHash: string): Promise<boolean> {
  const actualHash = await sha256Text(providedToken);
  let difference = actualHash.length ^ expectedHash.length;
  // SHA-256 hex always has 64 characters; no early return on a differing byte.
  for (let index = 0; index < actualHash.length; index += 1) {
    difference |= actualHash.charCodeAt(index) ^ (expectedHash.charCodeAt(index) || 0);
  }
  return difference === 0;
}

export class D1ScoreAttackRepository implements ScoreAttackRepository {
  constructor(private readonly db: D1Database) {}

  async getSongNotesById(songId: string): Promise<number | null> {
    const row = await this.db.prepare('SELECT notes FROM tournament_songs WHERE id = ?').bind(songId).first<{ notes: number | null }>();
    return row?.notes ?? null;
  }

  async getSubmissionByUniqueKey(tournamentId: string, songId: string, browserId: string): Promise<StoredSubmission | null> {
    const row = await this.db.prepare(`SELECT ${submissionSelect} FROM submissions WHERE tournament_id = ? AND song_id = ? AND browser_id = ?`)
      .bind(tournamentId, songId, browserId).first<SubmissionRow>();
    return row ? fromSubmissionRow(row) : null;
  }

  async upsertSubmission(record: StoredSubmission): Promise<SubmissionUpsertResult> {
    const entries = Object.entries(submissionColumns) as [keyof StoredSubmission, string][];
    const immutable = new Set<keyof StoredSubmission>(['id', 'tournamentId', 'songId', 'browserId', 'submittedAt']);
    const update = entries.filter(([key]) => !immutable.has(key)).map(([key, column]) =>
      `${column} = ${key === 'reviewNote' || key === 'reviewedAt' ? 'NULL' : `excluded.${column}`}`).join(', ');
    // D1 batches are transactional: snapshot and replacement cannot interleave with another UPSERT.
    const [previous, written] = await this.db.batch<SubmissionRow>([
      this.db.prepare(`SELECT ${submissionSelect} FROM submissions WHERE tournament_id = ? AND song_id = ? AND browser_id = ?`)
        .bind(record.tournamentId, record.songId, record.browserId),
      this.db.prepare(`INSERT INTO submissions (${entries.map(([, column]) => column).join(', ')})
        VALUES (${entries.map(() => '?').join(', ')})
        ON CONFLICT(tournament_id, song_id, browser_id) DO UPDATE SET ${update}
        RETURNING ${submissionSelect}`)
        .bind(...entries.map(([key]) => typeof record[key] === 'boolean' ? Number(record[key]) : record[key])),
    ]);
    const row = written?.results[0];
    if (!row) throw new Error('Submission UPSERT returned no row');
    return { submission: fromSubmissionRow(row), isUpdated: Boolean(previous?.results.length), previousImageKey: previous?.results[0]?.imageKey ?? null };
  }

  async listSubmissionsForAdmin(tournamentId: string, filters: ScoreAttackAdminSubmissionsRequest) {
    const [counts, items] = await this.db.batch<{ total: number; approved: number; needsReview: number; rejected: number } | SubmissionRow>([
      this.db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(status = 'approved'), 0) AS approved,
        COALESCE(SUM(status = 'needs_review'), 0) AS needsReview, COALESCE(SUM(status = 'rejected'), 0) AS rejected
        FROM submissions WHERE tournament_id = ?`).bind(tournamentId),
      this.db.prepare(`SELECT ${submissionSelect} FROM submissions WHERE tournament_id = ?
        AND (? IS NULL OR status = ?) AND (? IS NULL OR song_id = ?) ORDER BY updated_at DESC, id ASC`)
        .bind(tournamentId, filters.status ?? null, filters.status ?? null, filters.songId ?? null, filters.songId ?? null),
    ]);
    return {
      counts: counts!.results[0] as ScoreAttackAdminSubmissionsResponse['counts'],
      items: (items!.results as SubmissionRow[]).map(fromSubmissionRow),
    };
  }

  async getSubmissionById(tournamentId: string, submissionId: string): Promise<StoredSubmission | null> {
    const row = await this.db.prepare(`SELECT ${submissionSelect} FROM submissions WHERE tournament_id = ? AND id = ?`)
      .bind(tournamentId, submissionId).first<SubmissionRow>();
    return row ? fromSubmissionRow(row) : null;
  }

  async reviewSubmission(tournamentId: string, submissionId: string, patch: ScoreAttackSubmissionReviewRequest, reviewedAt: string): Promise<StoredSubmission | null> {
    const row = await this.db.prepare(`UPDATE submissions SET status = ?, ex_score = COALESCE(?, ex_score),
      miss_count = CASE WHEN ? THEN ? ELSE miss_count END, review_note = ?, reviewed_at = ?,
      ocr_verified = CASE WHEN (? IS NOT NULL AND ? != ex_score) OR (? AND ? IS NOT miss_count) THEN 0 ELSE ocr_verified END
      WHERE tournament_id = ? AND id = ? RETURNING ${submissionSelect}`)
      .bind(patch.status, patch.exScore ?? null, Number(patch.missCount !== undefined), patch.missCount ?? null,
        patch.reviewNote ?? null, reviewedAt, patch.exScore ?? null, patch.exScore ?? null,
        Number(patch.missCount !== undefined), patch.missCount ?? null, tournamentId, submissionId).first<SubmissionRow>();
    return row ? fromSubmissionRow(row) : null;
  }

  async listApprovedSubmissionsForResults(tournamentId: string): Promise<StoredSubmission[]> {
    const rows = await this.db.prepare(`SELECT ${submissionSelect} FROM submissions WHERE tournament_id = ? AND status = 'approved'`)
      .bind(tournamentId).all<SubmissionRow>();
    return rows.results.map(fromSubmissionRow);
  }

  async createTournamentWithSongs(record: ScoreAttackTournamentRecord, songs: ScoreAttackSong[]): Promise<boolean> {
    const tournament = this.db.prepare(`
      INSERT INTO tournaments (
        id, title, hashtag, organizer_name, rule_summary, start_date, end_date,
        admin_token_hash, is_accepting_submissions, is_result_public, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      record.id, record.title, record.hashtag, record.organizerName ?? '', record.ruleSummary ?? '',
      record.startDate, record.endDate, record.adminTokenHash,
      Number(record.isAcceptingSubmissions), Number(record.isResultPublic), record.createdAt, record.updatedAt,
    );
    const songStatements = songs.map((song, index) => this.db.prepare(`
      INSERT INTO tournament_songs (
        id, tournament_id, chart_id, song_order, title, play_style, difficulty, level, rule_type, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      song.id, record.id, song.chartId ?? null, index, song.title, song.playStyle,
      song.difficulty, song.level, song.ruleType, song.notes ?? null, record.createdAt,
    ));
    try {
      await this.db.batch([tournament, ...songStatements]);
      return true;
    } catch (error) {
      if (error instanceof Error && /UNIQUE constraint failed: tournaments\.id\b/.test(error.message)) {
        return false;
      }
      throw error;
    }
  }

  async getTournamentById(id: string): Promise<StoredScoreAttackTournament | null> {
    const row = await this.db.prepare(`
      SELECT id, title, hashtag, organizer_name, rule_summary, start_date, end_date,
        admin_token_hash, is_accepting_submissions, is_result_public, created_at, updated_at
      FROM tournaments WHERE id = ?
    `).bind(id).first<TournamentRow>();
    if (!row) return null;
    const songs = await this.db.prepare(`
      SELECT id, chart_id, song_order, title, play_style, difficulty, level, rule_type, notes
      FROM tournament_songs WHERE tournament_id = ? ORDER BY song_order ASC
    `).bind(id).all<SongRow>();
    return {
      record: {
        id: row.id, title: row.title, hashtag: row.hashtag,
        organizerName: row.organizer_name, ruleSummary: row.rule_summary,
        startDate: row.start_date, endDate: row.end_date, adminTokenHash: row.admin_token_hash,
        isAcceptingSubmissions: row.is_accepting_submissions === 1,
        isResultPublic: row.is_result_public === 1, createdAt: row.created_at, updatedAt: row.updated_at,
      },
      songs: songs.results.map((song) => ({
        id: song.id, chartId: song.chart_id, songOrder: song.song_order, title: song.title,
        playStyle: song.play_style, difficulty: song.difficulty, level: song.level,
        ruleType: song.rule_type, notes: song.notes,
      })),
    };
  }

  async updateTournamentSettings(id: string, patch: ScoreAttackSettingsUpdateRequest, updatedAt: string): Promise<StoredScoreAttackTournament | null> {
    await this.db.prepare(`
      UPDATE tournaments SET
        is_accepting_submissions = COALESCE(?, is_accepting_submissions),
        is_result_public = COALESCE(?, is_result_public), updated_at = ?
      WHERE id = ?
    `).bind(
      patch.isAcceptingSubmissions === undefined ? null : Number(patch.isAcceptingSubmissions),
      patch.isResultPublic === undefined ? null : Number(patch.isResultPublic), updatedAt, id,
    ).run();
    return this.getTournamentById(id);
  }
}
