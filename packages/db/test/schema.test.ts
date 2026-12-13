import { describe, expect, it } from 'vitest';
import initSqlJs from 'sql.js';
import { createRequire } from 'node:module';

import { resolveImportMode2 } from '../src/app-db.js';
import { buildAtomicTempFileName } from '../src/opfs.js';
import { APP_DB_SCHEMA_SQL, migrateAppDatabase } from '../src/schema.js';

const require = createRequire(import.meta.url);
const sqlWasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');

async function createMemoryDb() {
  const SQL = await initSqlJs({
    locateFile: (file: string) => {
      if (file === 'sql-wasm.wasm') {
        return sqlWasmPath;
      }
      return file;
    },
  });
  const db = new SQL.Database();
  db.exec(APP_DB_SCHEMA_SQL);
  return db;
}

describe('db schema and mode2 import', () => {
  it('applies migration and sets user_version', async () => {
    const db = await createMemoryDb();
    const result = db.exec('PRAGMA user_version;');
    const userVersion = result[0]?.values?.[0]?.[0];
    expect(userVersion).toBe(5);
    db.close();
  });

  it('enforces unique chart per tournament', async () => {
    const db = await createMemoryDb();
    db.exec(`
      INSERT INTO tournaments(
        tournament_uuid, def_hash, tournament_name, owner, hashtag, start_date, end_date, is_imported, created_at, updated_at
      ) VALUES(
        't1', 'h1', 'name', 'owner', 'tag', '2026-02-01', '2026-02-28', 0, '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z'
      );
    `);

    db.exec(`INSERT INTO tournament_charts(tournament_uuid, chart_id) VALUES('t1', 100);`);
    expect(() => db.exec(`INSERT INTO tournament_charts(tournament_uuid, chart_id) VALUES('t1', 100);`)).toThrow();
    db.close();
  });

  it('adds needs_send column to evidences', async () => {
    const db = await createMemoryDb();
    const result = db.exec(`PRAGMA table_info('evidences');`);
    const rows = result[0]?.values ?? [];
    const columnNames = rows.map((row) => String(row[1]));
    expect(columnNames).toContain('needs_send');
    db.close();
  });

  it('adds publication columns to tournaments', async () => {
    const db = await createMemoryDb();
    const result = db.exec(`PRAGMA table_info('tournaments');`);
    const rows = result[0]?.values ?? [];
    const columnNames = rows.map((row) => String(row[1]));
    expect(columnNames).toEqual(
      expect.arrayContaining(['public_id', 'public_delete_token', 'public_status', 'last_publish_attempt_at']),
    );
    db.close();
  });

  it('resolves import mode2 branches', () => {
    expect(resolveImportMode2(null, 'h1')).toBe('insert');
    expect(resolveImportMode2('h1', 'h1')).toBe('already_imported');
    expect(resolveImportMode2('h1', 'h2')).toBe('conflict');
  });

  it('creates all v5 columns and constrains chart rules', async () => {
    const db = await createMemoryDb();
    try {
      const columns = (table: string) => db.exec(`PRAGMA table_info('${table}')`)[0]!.values.map((row) => row[1]);
      expect(columns('tournaments')).toEqual(expect.arrayContaining(['remote_tournament_id', 'admin_token']));
      expect(columns('tournament_charts')).toEqual(expect.arrayContaining(['remote_song_id', 'rule_type', 'notes']));
      db.exec(`INSERT INTO tournaments(tournament_uuid, def_hash, tournament_name, owner, hashtag, start_date, end_date, is_imported, created_at, updated_at)
        VALUES('t1', 'hash', 'name', '', 'tag', '2026-01-01', '2026-12-31', 0, 'now', 'now')`);
      expect(() => db.exec(`INSERT INTO tournament_charts(tournament_uuid, chart_id, rule_type) VALUES('t1', 1, 'invalid')`)).toThrow();
      expect(() => db.exec(`INSERT INTO tournament_charts(tournament_uuid, chart_id, rule_type) VALUES('t1', 1, NULL)`)).toThrow();
      db.exec(`INSERT INTO tournament_charts(tournament_uuid, chart_id, rule_type) VALUES('t1', 1, 'miss_count')`);
    } finally {
      db.close();
    }
  });

  it('migrates real v4 data to v5 without losing records and is idempotent', async () => {
    const db = await createMemoryDb();
    try {
      // Recreate the original v4 tables explicitly, independently of the v5 DDL.
      db.exec(`
        DROP TABLE evidences; DROP TABLE tournament_charts; DROP TABLE tournaments;
        CREATE TABLE tournaments (
          tournament_uuid TEXT PRIMARY KEY, source_tournament_uuid TEXT UNIQUE,
          def_hash TEXT NOT NULL, tournament_name TEXT NOT NULL, owner TEXT NOT NULL,
          hashtag TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL,
          is_imported INTEGER NOT NULL CHECK(is_imported IN (0,1)),
          public_id TEXT, public_delete_token TEXT,
          public_status TEXT NOT NULL DEFAULT 'unpublished' CHECK(public_status IN ('unpublished','publishing','published','retryable')),
          last_publish_attempt_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE tournament_charts (
          tournament_chart_id INTEGER PRIMARY KEY AUTOINCREMENT,
          tournament_uuid TEXT NOT NULL, chart_id INTEGER NOT NULL,
          UNIQUE(tournament_uuid, chart_id),
          FOREIGN KEY(tournament_uuid) REFERENCES tournaments(tournament_uuid) ON DELETE CASCADE
        );
        CREATE TABLE evidences (
          evidence_id INTEGER PRIMARY KEY AUTOINCREMENT, tournament_uuid TEXT NOT NULL,
          chart_id INTEGER NOT NULL, file_name TEXT NOT NULL, sha256 TEXT NOT NULL,
          width INTEGER NOT NULL, height INTEGER NOT NULL, update_seq INTEGER NOT NULL,
          needs_send INTEGER NOT NULL DEFAULT 1 CHECK(needs_send IN (0,1)),
          file_deleted INTEGER NOT NULL DEFAULT 0 CHECK(file_deleted IN (0,1)), deleted_at TEXT,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
          UNIQUE(tournament_uuid, chart_id),
          FOREIGN KEY(tournament_uuid) REFERENCES tournaments(tournament_uuid) ON DELETE CASCADE
        );
        PRAGMA user_version = 4;
        INSERT INTO tournaments VALUES('t1', 'source', 'hash', 'name', 'owner', 'tag', '2026-01-01', '2026-12-31', 1, 'public', 'token', 'published', 'attempt', 'created', 'updated');
        INSERT INTO tournament_charts VALUES(7, 't1', 100);
        INSERT INTO evidences VALUES(9, 't1', 100, 'evidence.webp', 'sha', 640, 480, 2, 0, 0, NULL, 'created', 'updated');
      `);
      expect(db.exec('PRAGMA user_version')[0]!.values[0]![0]).toBe(4);
      const before = ['tournaments', 'tournament_charts', 'evidences'].map((table) => db.exec(`SELECT * FROM ${table}`)[0]!.values);
      for (let run = 0; run < 2; run++) {
        await migrateAppDatabase(async (sql) => { db.exec(sql); });
        expect(db.exec('PRAGMA user_version')[0]!.values[0]![0]).toBe(5);
        expect(db.exec('SELECT * FROM tournaments')[0]!.values).toEqual(before[0]!.map((row) => [...row, null, null]));
        expect(db.exec('SELECT * FROM tournament_charts')[0]!.values).toEqual([[7, 't1', 100, null, 'ex_score', null]]);
        expect(db.exec('SELECT * FROM evidences')[0]!.values).toEqual(before[2]);
        expect(db.exec('PRAGMA foreign_key_check')).toEqual([]);
      }
      // Simulate a partially upgraded database whose existing rule column permits blanks.
      db.exec(`ALTER TABLE tournament_charts RENAME COLUMN rule_type TO old_rule_type;
        ALTER TABLE tournament_charts ADD COLUMN rule_type TEXT;
        UPDATE tournament_charts SET rule_type = NULL;
        INSERT INTO tournament_charts(tournament_uuid, chart_id, rule_type) VALUES('t1', 101, '  '), ('t1', 102, 'miss_count');`);
      await migrateAppDatabase(async (sql) => { db.exec(sql); });
      expect(db.exec('SELECT rule_type FROM tournament_charts ORDER BY chart_id')[0]!.values).toEqual([['ex_score'], ['ex_score'], ['miss_count']]);
    } finally {
      db.close();
    }
  });

  it('builds atomic tmp file names', () => {
    expect(buildAtomicTempFileName('app_data.sqlite', 'abc')).toBe('app_data.sqlite.tmp.abc');
  });
});
