import {
  AppError,
  PAYLOAD_VERSION,
  TournamentPayload,
  buildEvidenceFileName,
  buildTournamentDefHash,
  normalizeTournamentPayload,
  validateTournamentInput,
} from '@iidx/shared';

import { OpfsStorage } from './opfs.js';
import {
  ChartSummary,
  CreateTournamentInput,
  IdFactory,
  ImportTargetTournament,
  ImportTournamentResult,
  PlayerPlayEnv,
  PlayerProfile,
  RuntimeClock,
  SongSummary,
  SongMasterChartDetail,
  TournamentDetailChart,
  TournamentDetailItem,
  TournamentListItem,
  TournamentPublicationStatus,
  TournamentTab,
} from './models.js';
import { migrateAppDatabase } from './schema.js';
import { SqliteDbId, SqliteWorkerClient } from './sqlite-client.js';

const APP_DB_URI = 'file:app_data.sqlite?vfs=opfs';
const APP_DB_FILE_NAME = 'app_data.sqlite';
const SONG_MASTER_DIR = 'song_master';
const SONG_MASTER_META_FILE = `${SONG_MASTER_DIR}/latest_meta.json`;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function dbTodayJst(): string {
  const now = new Date();
  const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return jst.toISOString().slice(0, 10);
}

function normalizeDbDate(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return fallback;
  }
  const text = value.trim();
  if (ISO_DATE_RE.test(text)) {
    return text;
  }

  const leadingIso = text.match(/^(\d{4}-\d{2}-\d{2})/);
  const leadingIsoDate = leadingIso?.[1];
  if (leadingIsoDate) {
    return leadingIsoDate;
  }

  const slash = text.match(/^(\d{4})\/(\d{2})\/(\d{2})/);
  const slashYear = slash?.[1];
  const slashMonth = slash?.[2];
  const slashDay = slash?.[3];
  if (slashYear && slashMonth && slashDay) {
    return `${slashYear}-${slashMonth}-${slashDay}`;
  }

  const parsed = new Date(text);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }

  return fallback;
}

function normalizeDbText(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const text = String(value).trim();
  return text.length > 0 ? text : null;
}

function normalizeChartNotes(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') {
    return null;
  }
  const notes = Number(value);
  return Number.isSafeInteger(notes) && notes > 0 ? notes : null;
}

function normalizeTournamentPublicationStatus(value: unknown): TournamentPublicationStatus {
  const normalized = normalizeDbText(value);
  if (
    normalized === 'publishing' ||
    normalized === 'published' ||
    normalized === 'retryable'
  ) {
    return normalized;
  }
  return 'unpublished';
}

function toSongDisplayTitle(title: unknown, titleQualifier: unknown): string | null {
  const normalizedTitle = normalizeDbText(title);
  if (!normalizedTitle) {
    return null;
  }
  const normalizedQualifier = normalizeDbText(titleQualifier);
  if (!normalizedQualifier || normalizedQualifier === '(AC)') {
    return normalizedTitle;
  }
  return `${normalizedTitle}${normalizedQualifier}`;
}

function isSongSearchDebugEnabled(): boolean {
  const g = globalThis as { __IIDX_DEBUG_SONG_SEARCH__?: unknown; localStorage?: Storage };
  if (g.__IIDX_DEBUG_SONG_SEARCH__ === true) {
    return true;
  }
  if (g.localStorage) {
    try {
      return g.localStorage.getItem('iidx:debug:song-search') === '1';
    } catch {
      return false;
    }
  }
  return false;
}

function debugSongSearch(message: string, payload?: unknown): void {
  if (!isSongSearchDebugEnabled()) {
    return;
  }
  if (payload === undefined) {
    console.info(`[song-search] ${message}`);
    return;
  }
  console.info(`[song-search] ${message}`, payload);
}

interface SongMasterMetaFile {
  file_name?: string;
  schema_version?: string | number;
  sha256?: string;
  byte_size?: string | number;
  generated_at?: string;
  updated_at?: string;
  downloaded_at?: string;
}

function pickMetaValue(...values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    if (typeof value !== 'string') {
      continue;
    }
    const normalized = value.trim();
    if (normalized.length > 0) {
      return normalized;
    }
  }
  return null;
}

interface SongSearchRow {
  music_id?: unknown;
  title?: unknown;
  title_qualifier?: unknown;
  version_code?: unknown;
  [key: string]: unknown;
}

const defaultClock: RuntimeClock = {
  nowIso: () => new Date().toISOString(),
  todayJst: () => dbTodayJst(),
};

const defaultIdFactory: IdFactory = {
  uuid: () => crypto.randomUUID(),
};

export type LegacyImportMode2Decision = 'insert' | 'already_imported' | 'conflict';

export function resolveImportMode2(existingDefHash: string | null, incomingDefHash: string): LegacyImportMode2Decision {
  if (!existingDefHash) {
    return 'insert';
  }
  if (existingDefHash === incomingDefHash) {
    return 'already_imported';
  }
  return 'conflict';
}

interface EvidenceUpsertInput {
  tournamentUuid: string;
  chartId: number;
  sha256: string;
  width: number;
  height: number;
}

export interface EvidenceRecord {
  tournamentUuid: string;
  chartId: number;
  fileName: string;
  sha256: string;
  width: number;
  height: number;
  updateSeq: number;
  needsSend: boolean;
  fileDeleted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EvidenceCleanupEstimate {
  thresholdDate: string;
  targetTournamentCount: number;
  targetImageCount: number;
  estimatedReleaseBytes: number | null;
  unknownSizeCount: number;
}

export interface EvidenceCleanupResult {
  thresholdDate: string;
  deletedTournamentCount: number;
  deletedImageCount: number;
  releasedBytes: number | null;
  unknownSizeCount: number;
  executedAt: string;
}

export class AppDatabase {
  private dbId: SqliteDbId | null = null;

  constructor(
    private readonly client: SqliteWorkerClient,
    private readonly opfs: OpfsStorage,
    private readonly clock: RuntimeClock = defaultClock,
    private readonly idFactory: IdFactory = defaultIdFactory,
  ) {}

  async init(): Promise<void> {
    if (this.dbId !== null) {
      return;
    }
    this.dbId = await this.client.open({ filename: APP_DB_URI });
    await migrateAppDatabase((sql) => this.exec(sql));
  }

  async dispose(): Promise<void> {
    if (this.dbId !== null) {
      await this.client.close(this.dbId);
      this.dbId = null;
    }
  }

  private requireDbId(): SqliteDbId {
    if (this.dbId === null) {
      throw new Error('AppDatabase is not initialized.');
    }
    return this.dbId;
  }

  private async exec(sql: string, bind?: unknown[]): Promise<void> {
    const options = bind ? { dbId: this.requireDbId(), sql, bind } : { dbId: this.requireDbId(), sql };
    await this.client.exec(options);
  }

  private async query<T extends Record<string, unknown>>(sql: string, bind?: unknown[]): Promise<T[]> {
    const options = bind ? { dbId: this.requireDbId(), sql, bind } : { dbId: this.requireDbId(), sql };
    return this.client.query<T>(options);
  }

  private async readSongMasterMetaFile(): Promise<SongMasterMetaFile | null> {
    try {
      const bytes = await this.opfs.readFile(SONG_MASTER_META_FILE);
      const text = new TextDecoder().decode(bytes);
      const parsed = JSON.parse(text) as SongMasterMetaFile;
      return parsed;
    } catch {
      return null;
    }
  }

  async hasSongMaster(): Promise<boolean> {
    const meta = await this.getSongMasterMeta();
    const fileName = meta.song_master_file_name;
    if (!fileName) {
      return false;
    }
    return this.opfs.fileExists(`${SONG_MASTER_DIR}/${fileName}`);
  }

  async setSetting(key: string, value: string): Promise<void> {
    await this.exec(
      `INSERT OR REPLACE INTO app_settings("key", value) VALUES(?, ?)`,
      [key, value],
    );
  }

  async getOrCreateBrowserId(): Promise<string> {
    const existing = await this.getSetting('player.browser_id');
    if (existing && existing.trim().length > 0) {
      return existing;
    }
    const browserId = this.idFactory.uuid();
    await this.setSetting('player.browser_id', browserId);
    return browserId;
  }

  async getPlayerProfile(): Promise<PlayerProfile> {
    const djName = (await this.getSetting('player.dj_name')) ?? '';
    const playEnv = await this.getSetting('player.default_play_env');
    return { djName, defaultPlayEnv: playEnv === 'AC' || playEnv === 'INF' ? playEnv : '' };
  }

  async setPlayerProfile(profile: { djName: string; defaultPlayEnv: PlayerPlayEnv }): Promise<void> {
    if (profile.defaultPlayEnv !== 'AC' && profile.defaultPlayEnv !== 'INF' && profile.defaultPlayEnv !== '') {
      throw new Error('defaultPlayEnv must be AC, INF, or an empty string.');
    }
    const djName = profile.djName.trim();
    await this.exec('BEGIN IMMEDIATE TRANSACTION');
    try {
      await this.setSetting('player.dj_name', djName);
      await this.setSetting('player.default_play_env', profile.defaultPlayEnv);
      await this.exec('COMMIT');
    } catch (error) {
      await this.exec('ROLLBACK');
      throw error;
    }
  }

  async getSetting(key: string): Promise<string | null> {
    const rows = await this.query<{ key: string; value: string }>(
      'SELECT "key" as key, value FROM app_settings',
    );
    const row = rows.find((entry) => entry.key === key);
    return row?.value ?? null;
  }

  async getSongMasterMeta(): Promise<Record<string, string | null>> {
    const keys = [
      'song_master_file_name',
      'song_master_schema_version',
      'song_master_sha256',
      'song_master_byte_size',
      'song_master_generated_at',
      'song_master_updated_at',
      'song_master_downloaded_at',
      'last_song_master_file_name',
      'last_song_master_schema_version',
      'last_song_master_sha256',
      'last_song_master_byte_size',
      'last_song_master_generated_at',
      'last_song_master_downloaded_at',
    ];

    const result: Record<string, string | null> = {};
    for (const key of keys) {
      result[key] = await this.getSetting(key);
    }

    const fileMeta = await this.readSongMasterMetaFile();
    const metaFileName =
      fileMeta && typeof fileMeta.file_name === 'string' && fileMeta.file_name.length > 0 ? fileMeta.file_name : null;
    const metaSchemaVersion =
      fileMeta && fileMeta.schema_version !== undefined && fileMeta.schema_version !== null
        ? String(fileMeta.schema_version)
        : null;
    const metaSha256 = fileMeta && typeof fileMeta.sha256 === 'string' && fileMeta.sha256.length > 0 ? fileMeta.sha256 : null;
    const metaByteSize =
      fileMeta && fileMeta.byte_size !== undefined && fileMeta.byte_size !== null ? String(fileMeta.byte_size) : null;
    const metaGeneratedAt =
      fileMeta && typeof fileMeta.generated_at === 'string'
        ? fileMeta.generated_at
        : fileMeta && typeof fileMeta.updated_at === 'string'
          ? fileMeta.updated_at
          : null;
    const metaDownloadedAt = fileMeta && typeof fileMeta.downloaded_at === 'string' ? fileMeta.downloaded_at : null;

    const fileName = pickMetaValue(result.last_song_master_file_name, result.song_master_file_name, metaFileName);
    const schemaVersion = pickMetaValue(
      result.last_song_master_schema_version,
      result.song_master_schema_version,
      metaSchemaVersion,
    );
    const sha256 = pickMetaValue(result.last_song_master_sha256, result.song_master_sha256, metaSha256);
    const byteSize = pickMetaValue(result.last_song_master_byte_size, result.song_master_byte_size, metaByteSize);
    const generatedAt = pickMetaValue(
      result.last_song_master_generated_at,
      result.song_master_generated_at,
      result.song_master_updated_at,
      metaGeneratedAt,
    );
    const downloadedAt = pickMetaValue(
      result.last_song_master_downloaded_at,
      result.song_master_downloaded_at,
      metaDownloadedAt,
    );

    return {
      song_master_file_name: fileName,
      song_master_schema_version: schemaVersion,
      song_master_sha256: sha256,
      song_master_byte_size: byteSize,
      song_master_generated_at: generatedAt,
      song_master_updated_at: generatedAt,
      song_master_downloaded_at: downloadedAt,
      last_song_master_file_name: fileName,
      last_song_master_schema_version: schemaVersion,
      last_song_master_sha256: sha256,
      last_song_master_byte_size: byteSize,
      last_song_master_generated_at: generatedAt,
      last_song_master_downloaded_at: downloadedAt,
    };
  }

  async createTournament(input: CreateTournamentInput): Promise<string> {
    const issues = validateTournamentInput(
      {
        tournamentName: input.tournamentName,
        owner: input.owner,
        hashtag: input.hashtag,
        startDate: input.startDate,
        endDate: input.endDate,
        chartIds: input.chartIds,
      },
      this.clock.todayJst(),
    );
    if (issues.length > 0) {
      throw new AppError('TOURNAMENT_VALIDATION_FAILED', {
        message: 'tournament validation failed',
        params: {
          issue: issues[0],
          issues,
        },
      });
    }

    const tournamentUuid = input.tournamentUuid ?? this.idFactory.uuid();
    const now = this.clock.nowIso();
    const publicStatus = input.publicStatus ?? 'unpublished';
    const lastPublishAttemptAt =
      input.lastPublishAttemptAt ?? (publicStatus === 'publishing' ? now : null);
    const payload: TournamentPayload = normalizeTournamentPayload({
      v: PAYLOAD_VERSION,
      uuid: tournamentUuid,
      name: input.tournamentName,
      owner: input.owner,
      hashtag: input.hashtag,
      start: input.startDate,
      end: input.endDate,
      charts: input.chartIds,
    });
    const defHash = buildTournamentDefHash(payload);

    await this.exec('BEGIN IMMEDIATE TRANSACTION');
    try {
      await this.exec(
        `INSERT INTO tournaments(
           tournament_uuid,
           source_tournament_uuid,
           def_hash,
           tournament_name,
           owner,
           hashtag,
           start_date,
           end_date,
           is_imported,
           public_id,
           public_delete_token,
           public_status,
           last_publish_attempt_at,
           remote_tournament_id,
           admin_token,
           created_at,
           updated_at
         ) VALUES(?, NULL, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?, ?, ?, ?, ?)`,
        [
          tournamentUuid,
          defHash,
          payload.name,
          payload.owner,
          payload.hashtag,
          payload.start,
          payload.end,
          publicStatus,
          lastPublishAttemptAt,
          input.remoteTournamentId ?? null,
          input.adminToken ?? null,
          now,
          now,
        ],
      );

      for (const chartId of payload.charts) {
        const meta = input.chartMetas?.find((entry) => entry.chartId === chartId);
        await this.exec(
          `INSERT INTO tournament_charts(tournament_uuid, chart_id, remote_song_id, rule_type, notes)
           VALUES(?, ?, ?, ?, ?)`,
          [tournamentUuid, chartId, meta?.remoteSongId ?? null, meta?.ruleType ?? 'ex_score', meta?.notes ?? null],
        );
      }
      await this.exec('COMMIT');
      return tournamentUuid;
    } catch (error) {
      await this.exec('ROLLBACK');
      throw error;
    }
  }

  async markTournamentPublishing(tournamentUuid: string): Promise<void> {
    const now = this.clock.nowIso();
    await this.exec(
      `UPDATE tournaments
       SET public_status = 'publishing',
           last_publish_attempt_at = ?,
           updated_at = ?
       WHERE tournament_uuid = ?`,
      [now, now, tournamentUuid],
    );
  }

  async markTournamentPublished(tournamentUuid: string, publicId: string, publicDeleteToken?: string | null): Promise<void> {
    const normalizedPublicId = normalizeDbText(publicId);
    if (!normalizedPublicId) {
      throw new Error('publicId is required.');
    }
    const normalizedPublicDeleteToken = normalizeDbText(publicDeleteToken);
    const now = this.clock.nowIso();
    await this.exec(
      `UPDATE tournaments
       SET public_id = ?,
           public_delete_token = ?,
           public_status = 'published',
           last_publish_attempt_at = ?,
           updated_at = ?
       WHERE tournament_uuid = ?`,
      [normalizedPublicId, normalizedPublicDeleteToken, now, now, tournamentUuid],
    );
  }

  async markTournamentPublishRetryable(tournamentUuid: string): Promise<void> {
    const now = this.clock.nowIso();
    await this.exec(
      `UPDATE tournaments
       SET public_status = 'retryable',
           last_publish_attempt_at = ?,
           updated_at = ?
       WHERE tournament_uuid = ?`,
      [now, now, tournamentUuid],
    );
  }

  async reconcileInterruptedTournamentPublications(): Promise<void> {
    const now = this.clock.nowIso();
    await this.exec(
      `UPDATE tournaments
       SET public_status = 'retryable',
           last_publish_attempt_at = COALESCE(last_publish_attempt_at, ?),
           updated_at = ?
       WHERE public_status = 'publishing'`,
      [now, now],
    );
  }

  async findImportTargetTournament(sourceTournamentUuid: string): Promise<ImportTargetTournament | null> {
    const today = this.clock.todayJst();
    const rows = await this.query<{
      tournament_uuid: string;
      source_tournament_uuid: string | null;
      tournament_name: string;
      owner: string;
      hashtag: string;
      start_date: string;
      end_date: string;
    }>(
      `
      SELECT
        t.tournament_uuid,
        t.source_tournament_uuid,
        t.tournament_name,
        t.owner,
        t.hashtag,
        t.start_date,
        t.end_date
      FROM tournaments t
      WHERE t.source_tournament_uuid = ?
         OR t.tournament_uuid = ?
      ORDER BY CASE WHEN t.source_tournament_uuid = ? THEN 0 ELSE 1 END ASC, t.created_at ASC
      LIMIT 1
      `,
      [sourceTournamentUuid, sourceTournamentUuid, sourceTournamentUuid],
    );

    const base = rows[0];
    if (!base) {
      return null;
    }

    const chartRows = await this.query<{ chart_id: number }>(
      `
      SELECT chart_id
      FROM tournament_charts
      WHERE tournament_uuid = ?
      ORDER BY tournament_chart_id ASC
      `,
      [base.tournament_uuid],
    );

    const chartIds = chartRows.map((row) => Number(row.chart_id));
    const startDate = normalizeDbDate(base.start_date, today);
    const endDate = normalizeDbDate(base.end_date, startDate);
    return {
      tournamentUuid: base.tournament_uuid,
      sourceTournamentUuid: base.source_tournament_uuid,
      tournamentName: base.tournament_name,
      owner: base.owner,
      hashtag: base.hashtag,
      startDate,
      endDate,
      chartIds,
    };
  }

  async listSongMasterChartsByIds(chartIds: number[]): Promise<SongMasterChartDetail[]> {
    const normalizedChartIds = [...new Set(chartIds)]
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value > 0)
      .sort((a, b) => a - b);
    if (normalizedChartIds.length === 0) {
      return [];
    }

    const fileName = await this.getSongMasterDbFileName();
    if (!fileName) {
      return [];
    }

    const exists = await this.opfs.fileExists(`${SONG_MASTER_DIR}/${fileName}`);
    if (!exists) {
      return [];
    }

    const placeholders = normalizedChartIds.map(() => '?').join(', ');
    const dbId = await this.client.open({ filename: `file:${SONG_MASTER_DIR}/${fileName}?vfs=opfs&immutable=1` });
    try {
      const hasTitleQualifierColumn = await this.hasMusicTitleQualifierColumn(dbId);
      const titleQualifierSelectSql = hasTitleQualifierColumn
        ? `COALESCE(m.title_qualifier, '') AS title_qualifier`
        : `'' AS title_qualifier`;
      const rows = await this.client.query<{
        chart_id: number;
        title: unknown;
        title_qualifier: unknown;
        play_style: unknown;
        difficulty: unknown;
        level: unknown;
        notes?: unknown;
      }>({
        dbId,
        sql: `
          SELECT c.chart_id, m.title, ${titleQualifierSelectSql}, c.play_style, c.difficulty, c.level, c.notes
          FROM chart c
          LEFT JOIN music m ON m.music_id = c.music_id
          WHERE c.chart_id IN (${placeholders})
          ORDER BY c.chart_id ASC
        `,
        bind: normalizedChartIds,
      });

      return rows.map((row) => {
        const chartId = Number(row.chart_id);
        const title = toSongDisplayTitle(row.title, row.title_qualifier);
        const playStyle = normalizeDbText(row.play_style);
        const difficulty = normalizeDbText(row.difficulty);
        const level = normalizeDbText(row.level);
        return {
          chartId,
          title: title ?? `chart:${chartId}`,
          playStyle: playStyle ?? '-',
          difficulty: difficulty ?? '-',
          level: level ?? '-',
          notes: normalizeChartNotes(row.notes),
        };
      });
    } finally {
      await this.client.close(dbId);
    }
  }

  async importTournament(payloadInput: TournamentPayload): Promise<ImportTournamentResult> {
    const payload = normalizeTournamentPayload(payloadInput, { nowDate: this.clock.todayJst() });
    const incomingDefHash = buildTournamentDefHash(payload);
    const existing = await this.findImportTargetTournament(payload.uuid);
    if (existing) {
      if (existing.startDate !== payload.start || existing.endDate !== payload.end) {
        return {
          status: 'incompatible',
          tournamentUuid: existing.tournamentUuid,
          reason: 'period_mismatch',
        };
      }

      const existingChartSet = new Set(existing.chartIds);
      const addedChartIds = payload.charts.filter((chartId) => !existingChartSet.has(chartId));
      const existingCharts = payload.charts.length - addedChartIds.length;
      if (addedChartIds.length === 0) {
        return {
          status: 'unchanged',
          tournamentUuid: existing.tournamentUuid,
          addedCharts: 0,
          existingCharts,
        };
      }

      const mergedHashPayload: TournamentPayload = normalizeTournamentPayload({
        v: PAYLOAD_VERSION,
        uuid: existing.sourceTournamentUuid ?? existing.tournamentUuid,
        name: existing.tournamentName,
        owner: existing.owner,
        hashtag: existing.hashtag,
        start: existing.startDate,
        end: existing.endDate,
        charts: [...new Set([...existing.chartIds, ...addedChartIds])],
      });
      const mergedDefHash = buildTournamentDefHash(mergedHashPayload);
      const now = this.clock.nowIso();

      await this.exec('BEGIN IMMEDIATE TRANSACTION');
      try {
        for (const chartId of addedChartIds) {
          await this.exec(
            `INSERT INTO tournament_charts(tournament_uuid, chart_id)
             VALUES(?, ?)`,
            [existing.tournamentUuid, chartId],
          );
        }
        await this.exec(
          `UPDATE tournaments
           SET def_hash = ?,
               updated_at = ?
           WHERE tournament_uuid = ?`,
          [mergedDefHash, now, existing.tournamentUuid],
        );
        await this.exec('COMMIT');
      } catch (error) {
        await this.exec('ROLLBACK');
        throw error;
      }

      return {
        status: 'merged',
        tournamentUuid: existing.tournamentUuid,
        addedCharts: addedChartIds.length,
        existingCharts,
      };
    }

    const tournamentUuid = this.idFactory.uuid();
    const now = this.clock.nowIso();

    await this.exec('BEGIN IMMEDIATE TRANSACTION');
    try {
      await this.exec(
        `INSERT INTO tournaments(
           tournament_uuid,
           source_tournament_uuid,
           def_hash,
           tournament_name,
           owner,
           hashtag,
           start_date,
           end_date,
           is_imported,
           created_at,
           updated_at
         ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          tournamentUuid,
          payload.uuid,
          incomingDefHash,
          payload.name,
          payload.owner,
          payload.hashtag,
          payload.start,
          payload.end,
          now,
          now,
        ],
      );

      for (const chartId of payload.charts) {
        await this.exec(
          `INSERT INTO tournament_charts(tournament_uuid, chart_id)
           VALUES(?, ?)`,
          [tournamentUuid, chartId],
        );
      }

      await this.exec('COMMIT');
      return {
        status: 'imported',
        tournamentUuid,
        addedCharts: payload.charts.length,
        existingCharts: 0,
      };
    } catch (error) {
      await this.exec('ROLLBACK');
      throw error;
    }
  }

  private whereAndSortForTab(tab: TournamentTab): { whereSql: string; bind: unknown[]; orderSql: string } {
    const today = this.clock.todayJst();
    if (tab === 'active') {
      return {
        whereSql: 'WHERE t.start_date <= ? AND t.end_date >= ?',
        bind: [today, today],
        orderSql: 'ORDER BY t.end_date ASC, t.start_date ASC',
      };
    }
    if (tab === 'upcoming') {
      return {
        whereSql: 'WHERE t.start_date > ?',
        bind: [today],
        orderSql: 'ORDER BY t.start_date ASC, t.end_date ASC',
      };
    }
    return {
      whereSql: 'WHERE t.end_date < ?',
      bind: [today],
      orderSql: 'ORDER BY t.end_date DESC, t.start_date DESC',
    };
  }

  async listTournaments(tab: TournamentTab): Promise<TournamentListItem[]> {
    const filter = this.whereAndSortForTab(tab);
    const today = this.clock.todayJst();
    const rows = await this.query<{
      tournament_uuid: string;
      source_tournament_uuid: string | null;
      tournament_name: string;
      owner: string;
      hashtag: string;
      start_date: string;
      end_date: string;
      is_imported: number;
      public_id: string | null;
      public_delete_token: string | null;
      public_status: string | null;
      last_publish_attempt_at: string | null;
      remote_tournament_id: string | null;
      admin_token: string | null;
      chart_count: number;
      submitted_count: number;
      send_waiting_count: number;
    }>(
      `
      SELECT
        t.tournament_uuid,
        t.source_tournament_uuid,
        t.tournament_name,
        t.owner,
        t.hashtag,
        t.start_date,
        t.end_date,
        t.is_imported,
        t.public_id,
        t.public_delete_token,
        t.public_status,
        t.last_publish_attempt_at,
        t.remote_tournament_id,
        t.admin_token,
        COUNT(DISTINCT tc.chart_id) AS chart_count,
        COUNT(DISTINCT CASE WHEN e.file_deleted = 0 THEN tc.chart_id END) AS submitted_count,
        COUNT(DISTINCT CASE WHEN e.file_deleted = 0 AND e.needs_send = 1 THEN tc.chart_id END) AS send_waiting_count
      FROM tournaments t
      INNER JOIN tournament_charts tc ON tc.tournament_uuid = t.tournament_uuid
      LEFT JOIN evidences e
        ON e.tournament_uuid = tc.tournament_uuid
        AND e.chart_id = tc.chart_id
      ${filter.whereSql}
      GROUP BY t.tournament_uuid
      ${filter.orderSql}
      `,
      filter.bind,
    );

    return rows.map((row) => {
      const chartCount = Number(row.chart_count);
      const submittedCount = Number(row.submitted_count);
      const sendWaitingCount = Number(row.send_waiting_count);
      const startDate = normalizeDbDate(row.start_date, today);
      const endDate = normalizeDbDate(row.end_date, startDate);
      return {
        tournamentUuid: row.tournament_uuid,
        sourceTournamentUuid: row.source_tournament_uuid,
        tournamentName: row.tournament_name,
        owner: row.owner,
        hashtag: row.hashtag,
        startDate,
        endDate,
        isImported: row.is_imported === 1,
        chartCount,
        submittedCount,
        sendWaitingCount,
        pendingCount: Math.max(0, chartCount - submittedCount),
        publicId: row.public_id,
        publicDeleteToken: row.public_delete_token,
        publicStatus: normalizeTournamentPublicationStatus(row.public_status),
        lastPublishAttemptAt: row.last_publish_attempt_at,
        remoteTournamentId: row.remote_tournament_id,
        adminToken: row.admin_token,
      };
    });
  }

  async getTournamentDetail(tournamentUuid: string): Promise<TournamentDetailItem | null> {
    const today = this.clock.todayJst();
    const tournamentRows = await this.query<{
      tournament_uuid: string;
      source_tournament_uuid: string | null;
      def_hash: string;
      tournament_name: string;
      owner: string;
      hashtag: string;
      start_date: string;
      end_date: string;
      is_imported: number;
      public_id: string | null;
      public_delete_token: string | null;
      public_status: string | null;
      last_publish_attempt_at: string | null;
      remote_tournament_id: string | null;
      admin_token: string | null;
      chart_count: number;
      submitted_count: number;
      send_waiting_count: number;
      last_submitted_at: string | null;
    }>(
      `
      SELECT
        t.tournament_uuid,
        t.source_tournament_uuid,
        t.def_hash,
        t.tournament_name,
        t.owner,
        t.hashtag,
        t.start_date,
        t.end_date,
        t.is_imported,
        t.public_id,
        t.public_delete_token,
        t.public_status,
        t.last_publish_attempt_at,
        t.remote_tournament_id,
        t.admin_token,
        COUNT(DISTINCT tc.chart_id) AS chart_count,
        COUNT(DISTINCT CASE WHEN e.file_deleted = 0 THEN tc.chart_id END) AS submitted_count,
        COUNT(DISTINCT CASE WHEN e.file_deleted = 0 AND e.needs_send = 1 THEN tc.chart_id END) AS send_waiting_count,
        MAX(CASE WHEN e.file_deleted = 0 THEN e.updated_at END) AS last_submitted_at
      FROM tournaments t
      INNER JOIN tournament_charts tc ON tc.tournament_uuid = t.tournament_uuid
      LEFT JOIN evidences e
        ON e.tournament_uuid = tc.tournament_uuid
        AND e.chart_id = tc.chart_id
      WHERE t.tournament_uuid = ?
      GROUP BY t.tournament_uuid
      `,
      [tournamentUuid],
    );

    const base = tournamentRows[0];
    if (!base) {
      return null;
    }

    const charts = await this.getTournamentCharts(tournamentUuid);
    const startDate = normalizeDbDate(base.start_date, today);
    const endDate = normalizeDbDate(base.end_date, startDate);

    return {
      tournamentUuid: base.tournament_uuid,
      sourceTournamentUuid: base.source_tournament_uuid,
      defHash: base.def_hash,
      tournamentName: base.tournament_name,
      owner: base.owner,
      hashtag: base.hashtag,
      startDate,
      endDate,
      isImported: base.is_imported === 1,
      chartCount: Number(base.chart_count),
      submittedCount: Number(base.submitted_count),
      sendWaitingCount: Number(base.send_waiting_count),
      pendingCount: Math.max(0, Number(base.chart_count) - Number(base.submitted_count)),
      publicId: base.public_id,
      publicDeleteToken: base.public_delete_token,
      publicStatus: normalizeTournamentPublicationStatus(base.public_status),
      lastPublishAttemptAt: base.last_publish_attempt_at,
      remoteTournamentId: base.remote_tournament_id,
      adminToken: base.admin_token,
      lastSubmittedAt: base.last_submitted_at,
      charts,
    };
  }

  private async getSongMasterDbFileName(): Promise<string | null> {
    const meta = await this.getSongMasterMeta();
    return meta.song_master_file_name ?? null;
  }

  private async hasMusicTitleQualifierColumn(dbId: SqliteDbId): Promise<boolean> {
    const rows = await this.client.query<{ name?: unknown }>({
      dbId,
      sql: `PRAGMA table_info('music')`,
    });
    return rows.some((row) => normalizeDbText(row.name) === 'title_qualifier');
  }

  async searchSongsByPrefix(prefix: string, limit = 30): Promise<SongSummary[]> {
    const fileName = await this.getSongMasterDbFileName();
    debugSongSearch('search request', { prefix, limit, fileName });
    if (!fileName) {
      debugSongSearch('skip search: song master file name is missing');
      return [];
    }

    const normalizedPrefix = prefix.trim().toLowerCase();

    const dbId = await this.client.open({ filename: `file:${SONG_MASTER_DIR}/${fileName}?vfs=opfs&immutable=1` });
    try {
      const likePattern = normalizedPrefix.length > 0 ? `%${normalizedPrefix}%` : '%';
      const hasTitleQualifierColumn = await this.hasMusicTitleQualifierColumn(dbId);
      const titleQualifierSelectSql = hasTitleQualifierColumn
        ? `COALESCE(title_qualifier, '') AS title_qualifier`
        : `'' AS title_qualifier`;
      const rows = await this.client.query<SongSearchRow>({
        dbId,
        sql: `
          SELECT music_id, title, ${titleQualifierSelectSql}, COALESCE(version, '') AS version_code
          FROM music
          WHERE (is_ac_active = 1 OR is_inf_active = 1)
            AND (? = '' OR title_search_key LIKE ?)
          ORDER BY title_search_key ASC
          LIMIT ?
        `,
        bind: [normalizedPrefix, likePattern, limit],
      });

      debugSongSearch('raw rows loaded', {
        rowCount: rows.length,
        likePattern,
        sampleRows: rows.slice(0, 3),
      });

      const mapped: SongSummary[] = [];
      for (const row of rows) {
        const musicId = Number(row.music_id);
        const title = toSongDisplayTitle(row.title, row.title_qualifier);
        const version = row.version_code === null || row.version_code === undefined ? '' : String(row.version_code).trim();

        if (!Number.isFinite(musicId) || musicId <= 0 || !title) {
          debugSongSearch('drop invalid song row', { row });
          continue;
        }

        mapped.push({
          musicId,
          title,
          version,
        });
      }
      debugSongSearch('mapped rows', {
        rowCount: mapped.length,
        sample: mapped.slice(0, 3),
      });
      return mapped;
    } finally {
      await this.client.close(dbId);
    }
  }

  async getChartsByMusicAndStyle(musicId: number, playStyle: string): Promise<ChartSummary[]> {
    const fileName = await this.getSongMasterDbFileName();
    if (!fileName) {
      return [];
    }

    const dbId = await this.client.open({ filename: `file:${SONG_MASTER_DIR}/${fileName}?vfs=opfs&immutable=1` });
    try {
      const rows = await this.client.query<{
        chart_id: number;
        music_id: number;
        play_style: unknown;
        difficulty: unknown;
        level: unknown;
        is_active: number;
        notes?: unknown;
      }>({
        dbId,
        sql: `
          SELECT chart_id, music_id, play_style, difficulty, level, is_active, notes
          FROM chart
          WHERE music_id = ?
            AND play_style = ?
          ORDER BY chart_id ASC
        `,
        bind: [musicId, playStyle],
      });

      return rows.map((row) => ({
        chartId: Number(row.chart_id),
        musicId: Number(row.music_id),
        playStyle: normalizeDbText(row.play_style) ?? '-',
        difficulty: normalizeDbText(row.difficulty) ?? '-',
        level: normalizeDbText(row.level) ?? '-',
        isActive: Number(row.is_active),
        notes: normalizeChartNotes(row.notes),
      }));
    } finally {
      await this.client.close(dbId);
    }
  }

  private async getTournamentCharts(tournamentUuid: string): Promise<TournamentDetailChart[]> {
    const chartRows = await this.query<{
      chart_id: number;
      remote_song_id: string | null;
      rule_type: 'ex_score' | 'miss_count';
      notes: number | null;
      update_seq: number | null;
      needs_send: number | null;
      file_deleted: number | null;
    }>(
      `
      SELECT tc.chart_id, tc.remote_song_id, tc.rule_type, tc.notes, e.update_seq, e.needs_send, e.file_deleted
      FROM tournament_charts tc
      LEFT JOIN evidences e ON e.tournament_uuid = tc.tournament_uuid AND e.chart_id = tc.chart_id
      WHERE tc.tournament_uuid = ?
      ORDER BY tc.tournament_chart_id ASC
      `,
      [tournamentUuid],
    );

    if (chartRows.length === 0) {
      return [];
    }

    const toFallbackChart = (
      row: (typeof chartRows)[number],
      resolveIssue: 'MASTER_MISSING' | 'CHART_NOT_FOUND',
    ): TournamentDetailChart => {
      const chartId = Number(row.chart_id);
      const updateSeq = Number(row.update_seq ?? 0);
      const fileDeleted = Number(row.file_deleted ?? 0) === 1;
      const needsSend = Number(row.needs_send ?? 0) === 1;
      return {
        chartId,
        remoteSongId: row.remote_song_id,
        ruleType: row.rule_type,
        notes: row.notes,
        title: `chart:${chartId}`,
        playStyle: '-',
        difficulty: '-',
        level: '-',
        resolveIssue,
        submitted: updateSeq > 0 && !fileDeleted,
        updateSeq,
        needsSend,
        fileDeleted,
      };
    };

    const fileName = await this.getSongMasterDbFileName();
    if (!fileName) {
      return chartRows.map((row) => toFallbackChart(row, 'MASTER_MISSING'));
    }

    const exists = await this.opfs.fileExists(`${SONG_MASTER_DIR}/${fileName}`);
    if (!exists) {
      return chartRows.map((row) => toFallbackChart(row, 'MASTER_MISSING'));
    }

    const chartIds = chartRows.map((row) => Number(row.chart_id));
    const songMasterRows = await this.listSongMasterChartsByIds(chartIds);
    const songMasterByChartId = new Map<number, SongMasterChartDetail>();
    for (const row of songMasterRows) {
      songMasterByChartId.set(row.chartId, row);
    }

    return chartRows.map((row) => {
      const chartId = Number(row.chart_id);
      const updateSeq = Number(row.update_seq ?? 0);
      const fileDeleted = Number(row.file_deleted ?? 0) === 1;
      const needsSend = Number(row.needs_send ?? 0) === 1;
      const songMaster = songMasterByChartId.get(chartId);
      if (!songMaster) {
        return toFallbackChart(row, 'CHART_NOT_FOUND');
      }
      return {
        chartId,
        remoteSongId: row.remote_song_id,
        ruleType: row.rule_type,
        notes: row.notes,
        title: songMaster.title,
        playStyle: songMaster.playStyle,
        difficulty: songMaster.difficulty,
        level: songMaster.level,
        resolveIssue: null,
        submitted: updateSeq > 0 && !fileDeleted,
        updateSeq,
        needsSend,
        fileDeleted,
      };
    });
  }

  async upsertEvidenceMetadata(input: EvidenceUpsertInput): Promise<{ updated: boolean; updateSeq: number; fileName: string }> {
    const fileName = buildEvidenceFileName(input.tournamentUuid, input.chartId);
    const existing = await this.query<{ sha256: string; update_seq: number; file_deleted: number }>(
      `SELECT sha256, update_seq, file_deleted
       FROM evidences
       WHERE tournament_uuid = ?
         AND chart_id = ?
       LIMIT 1`,
      [input.tournamentUuid, input.chartId],
    );

    const now = this.clock.nowIso();
    if (existing[0] && existing[0].sha256 === input.sha256 && Number(existing[0].file_deleted) === 0) {
      return {
        updated: false,
        updateSeq: Number(existing[0].update_seq),
        fileName,
      };
    }

    // A replacement must never retain a reading token or submission for the previous image.
    await this.opfs.deleteFile(`${await this.getEvidenceRelativePath(input.tournamentUuid, input.chartId)}.submission`);
    if (existing[0]) {
      const nextSeq = Number(existing[0].update_seq) + 1;
      await this.exec(
        `UPDATE evidences
         SET file_name = ?,
             sha256 = ?,
             width = ?,
             height = ?,
             update_seq = ?,
             needs_send = 1,
             file_deleted = 0,
             deleted_at = NULL,
             updated_at = ?
         WHERE tournament_uuid = ?
           AND chart_id = ?`,
        [
          fileName,
          input.sha256,
          input.width,
          input.height,
          nextSeq,
          now,
          input.tournamentUuid,
          input.chartId,
        ],
      );
      return {
        updated: true,
        updateSeq: nextSeq,
        fileName,
      };
    }

    await this.exec(
      `INSERT INTO evidences(
         tournament_uuid,
         chart_id,
         file_name,
         sha256,
         width,
         height,
         update_seq,
         needs_send,
         file_deleted,
         created_at,
         updated_at
       ) VALUES(?, ?, ?, ?, ?, ?, 1, 1, 0, ?, ?)`,
      [
        input.tournamentUuid,
        input.chartId,
        fileName,
        input.sha256,
        input.width,
        input.height,
        now,
        now,
      ],
    );

    return {
      updated: true,
      updateSeq: 1,
      fileName,
    };
  }

  async getEvidenceRecord(tournamentUuid: string, chartId: number): Promise<EvidenceRecord | null> {
    const rows = await this.query<{
      tournament_uuid: string;
      chart_id: number;
      file_name: string;
      sha256: string;
      width: number;
      height: number;
      update_seq: number;
      needs_send: number;
      file_deleted: number;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT tournament_uuid, chart_id, file_name, sha256, width, height, update_seq, needs_send, file_deleted, created_at, updated_at
       FROM evidences
       WHERE tournament_uuid = ?
         AND chart_id = ?
       LIMIT 1`,
      [tournamentUuid, chartId],
    );

    const row = rows[0];
    if (!row) {
      return null;
    }

    return {
      tournamentUuid: row.tournament_uuid,
      chartId: Number(row.chart_id),
      fileName: row.file_name,
      sha256: row.sha256,
      width: Number(row.width),
      height: Number(row.height),
      updateSeq: Number(row.update_seq),
      needsSend: Number(row.needs_send) === 1,
      fileDeleted: Number(row.file_deleted) === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async getEvidenceRelativePath(tournamentUuid: string, chartId: number): Promise<string> {
    return `evidences/${tournamentUuid}/${chartId}.jpg`;
  }

  async deleteEvidence(tournamentUuid: string, chartId: number): Promise<boolean> {
    const record = await this.getEvidenceRecord(tournamentUuid, chartId);
    if (!record || record.fileDeleted) {
      return false;
    }

    const relativePath = await this.getEvidenceRelativePath(tournamentUuid, chartId);
    await this.opfs.deleteFile(relativePath);
    await this.opfs.deleteFile(`${relativePath}.submission`);

    const now = this.clock.nowIso();
    await this.exec(
      `UPDATE evidences
       SET file_deleted = 1,
           needs_send = 0,
           deleted_at = ?,
           updated_at = ?
       WHERE tournament_uuid = ?
         AND chart_id = ?`,
      [now, now, tournamentUuid, chartId],
    );

    return true;
  }

  async deleteTournament(tournamentUuid: string): Promise<void> {
    const evidenceRows = await this.query<{ chart_id: number }>(
      `SELECT chart_id
       FROM evidences
       WHERE tournament_uuid = ?`,
      [tournamentUuid],
    );

    for (const evidenceRow of evidenceRows) {
      const path = await this.getEvidenceRelativePath(tournamentUuid, Number(evidenceRow.chart_id));
      await this.opfs.deleteFile(path);
      await this.opfs.deleteFile(`${path}.submission`);
    }

    await this.exec('DELETE FROM tournaments WHERE tournament_uuid = ?', [tournamentUuid]);
  }

  async reconcileEvidenceFiles(): Promise<void> {
    const rows = await this.query<{ tournament_uuid: string; chart_id: number }>(
      `SELECT tournament_uuid, chart_id
       FROM evidences
       WHERE file_deleted = 0`,
    );

    const now = this.clock.nowIso();
    for (const row of rows) {
      const path = await this.getEvidenceRelativePath(row.tournament_uuid, Number(row.chart_id));
      const exists = await this.opfs.fileExists(path);
      if (!exists) {
        await this.opfs.deleteFile(`${path}.submission`);
        await this.exec(
          `UPDATE evidences
           SET file_deleted = 1,
               needs_send = 0,
               deleted_at = ?,
               updated_at = ?
           WHERE tournament_uuid = ?
             AND chart_id = ?`,
          [now, now, row.tournament_uuid, row.chart_id],
        );
      }
    }
  }

  async resetLocalData(): Promise<void> {
    await this.exec('BEGIN IMMEDIATE TRANSACTION');
    try {
      await this.exec('DELETE FROM tournaments');
      await this.exec('DELETE FROM app_settings');
      await this.exec('COMMIT');
    } catch (error) {
      await this.exec('ROLLBACK');
      throw error;
    }

    await this.opfs.deleteDirectory('evidences');
    await this.opfs.deleteDirectory(SONG_MASTER_DIR);
  }

  async setAutoDeleteConfig(enabled: boolean, days: number): Promise<void> {
    await this.setSetting('auto_delete_enabled', enabled ? '1' : '0');
    await this.setSetting('auto_delete_days', String(days));
  }

  async getAutoDeleteConfig(): Promise<{ enabled: boolean; days: number }> {
    const enabled = (await this.getSetting('auto_delete_enabled')) === '1';
    const days = Number(await this.getSetting('auto_delete_days')) || 0;
    return { enabled, days };
  }

  async getAppDbUserVersion(): Promise<number | null> {
    const rows = await this.query<Record<string, unknown>>('PRAGMA user_version;');
    const row = rows[0];
    if (!row) {
      return null;
    }
    const version = Number(Object.values(row)[0]);
    if (!Number.isInteger(version) || version < 0) {
      return null;
    }
    return version;
  }

  async getAppDbFileSize(): Promise<number | null> {
    try {
      const root = await this.opfs.getRoot();
      const fileHandle = await root.getFileHandle(APP_DB_FILE_NAME);
      const file = await fileHandle.getFile();
      const size = Number(file.size);
      return Number.isFinite(size) && size >= 0 ? size : null;
    } catch {
      return null;
    }
  }

  async getAppDbIntegrityCheck(): Promise<string> {
    const rows = await this.query<Record<string, unknown>>('PRAGMA integrity_check;');
    const row = rows[0];
    if (!row) {
      return 'unknown';
    }
    const first = Object.values(row)[0];
    const normalized = normalizeDbText(first);
    return normalized ?? String(first ?? 'unknown');
  }

  private resolveAutoDeleteThresholdDate(days: number): string {
    const normalizedDays = Number.isFinite(days) ? Math.max(0, Math.trunc(days)) : 0;
    const threshold = new Date(`${this.clock.todayJst()}T00:00:00.000Z`);
    threshold.setUTCDate(threshold.getUTCDate() - normalizedDays);
    return threshold.toISOString().slice(0, 10);
  }

  private async queryExpiredEvidenceRows(
    thresholdDate: string,
  ): Promise<Array<{ tournament_uuid: string; chart_id: number }>> {
    return this.query<{ tournament_uuid: string; chart_id: number }>(
      `
      SELECT e.tournament_uuid, e.chart_id
      FROM evidences e
      INNER JOIN tournaments t ON t.tournament_uuid = e.tournament_uuid
      WHERE e.file_deleted = 0
        AND t.end_date <= ?
      `,
      [thresholdDate],
    );
  }

  async estimateEvidenceCleanup(days: number): Promise<EvidenceCleanupEstimate> {
    const thresholdDate = this.resolveAutoDeleteThresholdDate(days);
    const rows = await this.queryExpiredEvidenceRows(thresholdDate);
    const targetTournaments = new Set<string>();
    let estimatedReleaseBytes = 0;
    let unknownSizeCount = 0;

    for (const row of rows) {
      targetTournaments.add(row.tournament_uuid);
      const path = await this.getEvidenceRelativePath(row.tournament_uuid, Number(row.chart_id));
      const size = await this.opfs.getFileSize(path);
      if (size === null) {
        unknownSizeCount += 1;
        continue;
      }
      estimatedReleaseBytes += size;
    }

    return {
      thresholdDate,
      targetTournamentCount: targetTournaments.size,
      targetImageCount: rows.length,
      estimatedReleaseBytes: unknownSizeCount === rows.length && rows.length > 0 ? null : estimatedReleaseBytes,
      unknownSizeCount,
    };
  }

  async purgeExpiredEvidence(days: number): Promise<EvidenceCleanupResult> {
    const thresholdDate = this.resolveAutoDeleteThresholdDate(days);
    const rows = await this.queryExpiredEvidenceRows(thresholdDate);
    const targetTournaments = new Set<string>();
    const now = this.clock.nowIso();
    let deletedImageCount = 0;
    let releasedBytes = 0;
    let unknownSizeCount = 0;

    for (const row of rows) {
      targetTournaments.add(row.tournament_uuid);
      const path = await this.getEvidenceRelativePath(row.tournament_uuid, Number(row.chart_id));
      const size = await this.opfs.getFileSize(path);
      if (size === null) {
        unknownSizeCount += 1;
      } else {
        releasedBytes += size;
      }
      await this.opfs.deleteFile(path);
      await this.opfs.deleteFile(`${path}.submission`);
      await this.exec(
        `UPDATE evidences
         SET file_deleted = 1,
             needs_send = 0,
             deleted_at = ?,
             updated_at = ?
         WHERE tournament_uuid = ?
           AND chart_id = ?`,
        [now, now, row.tournament_uuid, row.chart_id],
      );
      deletedImageCount += 1;
    }

    return {
      thresholdDate,
      deletedTournamentCount: targetTournaments.size,
      deletedImageCount,
      releasedBytes: unknownSizeCount === deletedImageCount && deletedImageCount > 0 ? null : releasedBytes,
      unknownSizeCount,
      executedAt: now,
    };
  }

  async purgeExpiredEvidenceIfNeeded(): Promise<number> {
    const config = await this.getAutoDeleteConfig();
    if (!config.enabled || config.days <= 0) {
      return 0;
    }

    const result = await this.purgeExpiredEvidence(config.days);
    return result.deletedImageCount;
  }

  async markEvidenceSendCompleted(tournamentUuid: string, chartIds: number[]): Promise<void> {
    const ids = chartIds
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value > 0);
    if (ids.length === 0) {
      return;
    }
    const placeholders = ids.map(() => '?').join(', ');
    await this.exec(
      `UPDATE evidences
       SET needs_send = 0
       WHERE tournament_uuid = ?
         AND file_deleted = 0
         AND update_seq > 0
         AND chart_id IN (${placeholders})`,
      [tournamentUuid, ...ids],
    );
  }

  async markEvidenceSendPending(tournamentUuid: string, chartIds: number[]): Promise<void> {
    const ids = chartIds
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value > 0);
    if (ids.length === 0) {
      return;
    }
    const placeholders = ids.map(() => '?').join(', ');
    await this.exec(
      `UPDATE evidences
       SET needs_send = 1
       WHERE tournament_uuid = ?
         AND file_deleted = 0
         AND update_seq > 0
         AND chart_id IN (${placeholders})`,
      [tournamentUuid, ...ids],
    );
  }
}
