export const APP_DB_USER_VERSION = 5;

export const APP_DB_SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS tournaments (
  tournament_uuid TEXT PRIMARY KEY,
  source_tournament_uuid TEXT UNIQUE,
  def_hash TEXT NOT NULL,
  tournament_name TEXT NOT NULL,
  owner TEXT NOT NULL,
  hashtag TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  is_imported INTEGER NOT NULL CHECK(is_imported IN (0,1)),
  public_id TEXT,
  public_delete_token TEXT,
  public_status TEXT NOT NULL DEFAULT 'unpublished' CHECK(public_status IN ('unpublished','publishing','published','retryable')),
  last_publish_attempt_at TEXT,
  remote_tournament_id TEXT,
  admin_token TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tournament_charts (
  tournament_chart_id INTEGER PRIMARY KEY AUTOINCREMENT,
  tournament_uuid TEXT NOT NULL,
  chart_id INTEGER NOT NULL,
  remote_song_id TEXT,
  rule_type TEXT NOT NULL DEFAULT 'ex_score' CHECK(rule_type IN ('ex_score', 'miss_count')),
  notes INTEGER,
  UNIQUE(tournament_uuid, chart_id),
  FOREIGN KEY(tournament_uuid) REFERENCES tournaments(tournament_uuid) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS evidences (
  evidence_id INTEGER PRIMARY KEY AUTOINCREMENT,
  tournament_uuid TEXT NOT NULL,
  chart_id INTEGER NOT NULL,
  file_name TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  update_seq INTEGER NOT NULL,
  needs_send INTEGER NOT NULL DEFAULT 1 CHECK(needs_send IN (0,1)),
  file_deleted INTEGER NOT NULL DEFAULT 0 CHECK(file_deleted IN (0,1)),
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(tournament_uuid, chart_id),
  FOREIGN KEY(tournament_uuid) REFERENCES tournaments(tournament_uuid) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tournaments_start_date ON tournaments(start_date);
CREATE INDEX IF NOT EXISTS idx_tournaments_end_date ON tournaments(end_date);
CREATE INDEX IF NOT EXISTS idx_tournament_charts_tournament_uuid ON tournament_charts(tournament_uuid);
CREATE INDEX IF NOT EXISTS idx_evidences_tournament_uuid ON evidences(tournament_uuid);
CREATE INDEX IF NOT EXISTS idx_evidences_file_deleted ON evidences(file_deleted);

PRAGMA user_version = 5;
`;

export async function migrateAppDatabase(executeSql: (sql: string) => Promise<void>): Promise<void> {
  await executeSql(APP_DB_SCHEMA_SQL);
  try {
    await executeSql(`
      ALTER TABLE tournaments
      ADD COLUMN public_id TEXT;
    `);
  } catch {
    // Column already exists.
  }
  try {
    await executeSql(`
      ALTER TABLE tournaments
      ADD COLUMN public_status TEXT NOT NULL DEFAULT 'unpublished' CHECK(public_status IN ('unpublished','publishing','published','retryable'));
    `);
  } catch {
    // Column already exists.
  }
  try {
    await executeSql(`
      ALTER TABLE tournaments
      ADD COLUMN public_delete_token TEXT;
    `);
  } catch {
    // Column already exists.
  }
  try {
    await executeSql(`
      ALTER TABLE tournaments
      ADD COLUMN last_publish_attempt_at TEXT;
    `);
  } catch {
    // Column already exists.
  }
  await executeSql(`
    UPDATE tournaments
    SET public_status = COALESCE(NULLIF(public_status, ''), 'unpublished')
    WHERE public_status IS NULL
       OR TRIM(public_status) = '';
  `);
  try {
    await executeSql(`
      ALTER TABLE evidences
      ADD COLUMN needs_send INTEGER NOT NULL DEFAULT 1 CHECK(needs_send IN (0,1));
    `);
  } catch {
    // Column already exists.
  }
  await executeSql(`
    UPDATE evidences
    SET needs_send = CASE
      WHEN file_deleted = 0 AND update_seq > 0 THEN COALESCE(needs_send, 1)
      ELSE 0
    END;
  `);
  for (const [table, column] of [
    ['tournaments', 'remote_tournament_id TEXT'],
    ['tournaments', 'admin_token TEXT'],
    ['tournament_charts', 'remote_song_id TEXT'],
    ['tournament_charts', "rule_type TEXT NOT NULL DEFAULT 'ex_score' CHECK(rule_type IN ('ex_score', 'miss_count'))"],
    ['tournament_charts', 'notes INTEGER'],
  ]) {
    try {
      await executeSql(`ALTER TABLE ${table} ADD COLUMN ${column};`);
    } catch {
      // Column already exists, as with the earlier additive migrations.
    }
  }
  await executeSql(`
    UPDATE tournament_charts
    SET rule_type = 'ex_score'
    WHERE rule_type IS NULL OR TRIM(rule_type) = '';
  `);
  await executeSql(`PRAGMA user_version = ${APP_DB_USER_VERSION};`);
}
