import { createRequire } from 'node:module';
import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/app-db.js';
import type { OpfsStorage } from '../src/opfs.js';
import type { SqliteWorkerClient } from '../src/sqlite-client.js';

const require = createRequire(import.meta.url);
const uuid = '11111111-1111-4111-8111-111111111111';

async function fixture() {
  const SQL = await initSqlJs({ locateFile: () => require.resolve('sql.js/dist/sql-wasm.wasm') });
  const sqlDb = new SQL.Database();
  const files = new Map<string, Uint8Array>();
  const opfs = {
    deleteFile: async (path: string) => { files.delete(path); },
    fileExists: async (path: string) => files.has(path),
    getFileSize: async (path: string) => files.get(path)?.byteLength ?? null,
  };
  const client = {
    open: async () => 1,
    exec: async ({ sql, bind }: { sql: string; bind?: unknown[] }) => { sqlDb.run(sql, bind as initSqlJs.BindParams); },
    query: async ({ sql, bind }: { sql: string; bind?: unknown[] }) => {
      const statement = sqlDb.prepare(sql, bind as initSqlJs.BindParams);
      try {
        const rows: Record<string, unknown>[] = [];
        while (statement.step()) rows.push(statement.getAsObject());
        return rows;
      } finally { statement.free(); }
    },
  };
  let today = '2026-01-01';
  const db = new AppDatabase(client as unknown as SqliteWorkerClient, opfs as OpfsStorage,
    { nowIso: () => '2026-12-15T00:00:00Z', todayJst: () => today });
  await db.init();
  await db.createTournament({ tournamentUuid: uuid, tournamentName: 'Draft lifecycle', owner: 'PLAYER', hashtag: 'IIDX',
    startDate: '2026-01-01', endDate: '2026-01-31', chartIds: [100], remoteTournamentId: 'remote' });
  today = '2026-12-15';
  const path = await db.getEvidenceRelativePath(uuid, 100);
  await db.upsertEvidenceMetadata({ tournamentUuid: uuid, chartId: 100, sha256: 'first', width: 1, height: 1 });
  files.set(path, new Uint8Array([1]));
  files.set(`${path}.submission`, new Uint8Array([2]));
  return { db, files, path, sqlDb };
}

describe('evidence and submission draft lifecycle', () => {
  it.each(['replace', 'delete', 'delete_tournament', 'expired', 'reconcile_missing', 'reregister_same'] as const)(
    'removes the associated signed draft on %s without a schema change', async action => {
      const f = await fixture();
      try {
        if (action === 'replace') await f.db.upsertEvidenceMetadata({ tournamentUuid: uuid, chartId: 100, sha256: 'second', width: 1, height: 1 });
        if (action === 'delete') await f.db.deleteEvidence(uuid, 100);
        if (action === 'delete_tournament') await f.db.deleteTournament(uuid);
        if (action === 'expired') await f.db.purgeExpiredEvidence(30);
        if (action === 'reconcile_missing') { f.files.delete(f.path); await f.db.reconcileEvidenceFiles(); }
        if (action === 'reregister_same') {
          await f.db.deleteEvidence(uuid, 100);
          f.files.set(f.path, new Uint8Array([1]));
          f.files.set(`${f.path}.submission`, new Uint8Array([2]));
          await f.db.upsertEvidenceMetadata({ tournamentUuid: uuid, chartId: 100, sha256: 'first', width: 1, height: 1 });
          expect(await f.db.getEvidenceRecord(uuid, 100)).toMatchObject({ updateSeq: 2, fileDeleted: false, needsSend: true });
        }
        expect(f.files.has(`${f.path}.submission`)).toBe(false);
        expect(f.sqlDb.exec('PRAGMA user_version')[0]!.values[0]![0]).toBe(5);
        if (action === 'replace') expect((await f.db.getEvidenceRecord(uuid, 100))!.updateSeq).toBe(2);
        if (action === 'delete' || action === 'expired') expect((await f.db.getEvidenceRecord(uuid, 100))!.fileDeleted).toBe(true);
      } finally { f.sqlDb.close(); }
    },
  );
});
