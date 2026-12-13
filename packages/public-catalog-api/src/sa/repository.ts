import {
  sha256Text,
  type ScoreAttackSettingsUpdateRequest,
  type ScoreAttackSong,
  type ScoreAttackTournament,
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
