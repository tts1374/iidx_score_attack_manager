import { createRequire } from 'node:module';
import initSqlJs from 'sql.js';
import { describe, expect, it, vi } from 'vitest';

import { AppDatabase } from '../src/app-db.js';
import type { PlayerPlayEnv } from '../src/models.js';
import type { OpfsStorage } from '../src/opfs.js';
import type { SqliteWorkerClient } from '../src/sqlite-client.js';

const require = createRequire(import.meta.url);

async function createAppDb() {
  const SQL = await initSqlJs({ locateFile: () => require.resolve('sql.js/dist/sql-wasm.wasm') });
  const db = new SQL.Database();
  const client = {
    open: async () => 1,
    close: async () => undefined,
    exec: async ({ sql, bind }: { sql: string; bind?: unknown[] }) => {
      if (bind) db.run(sql, bind as initSqlJs.BindParams);
      else db.exec(sql);
    },
    query: async ({ sql, bind }: { sql: string; bind?: unknown[] }) => {
      const statement = db.prepare(sql, bind as initSqlJs.BindParams);
      try {
        const rows: Record<string, unknown>[] = [];
        while (statement.step()) rows.push(statement.getAsObject());
        return rows;
      } finally {
        statement.free();
      }
    },
  };
  const uuid = vi.fn(() => '33333333-3333-4333-8333-333333333333');
  const makeAppDb = (useDefaultFactory = false) => new AppDatabase(
    client as unknown as SqliteWorkerClient,
    {} as OpfsStorage,
    undefined,
    useDefaultFactory ? undefined : { uuid },
  );
  const appDb = makeAppDb();
  await appDb.init();
  return { appDb, db, uuid, makeAppDb };
}

describe('AppDatabase player settings', () => {
  it.each([null, '', '  '])('creates, persists and reuses browser ID when stored value is %s', async (value) => {
    const { appDb, db, uuid, makeAppDb } = await createAppDb();
    try {
      if (value !== null) await appDb.setSetting('player.browser_id', value);
      const id = await appDb.getOrCreateBrowserId();
      expect(id).toBe('33333333-3333-4333-8333-333333333333');
      expect(await appDb.getSetting('player.browser_id')).toBe(id);
      expect(await appDb.getOrCreateBrowserId()).toBe(id);
      const reopened = makeAppDb();
      await reopened.init();
      expect(await reopened.getOrCreateBrowserId()).toBe(id);
      expect(uuid).toHaveBeenCalledTimes(1);
    } finally { db.close(); }
  });

  it('returns an existing nonempty ID unchanged and uses UUID v4 by default', async () => {
    const { appDb, db, uuid, makeAppDb } = await createAppDb();
    try {
      await appDb.setSetting('player.browser_id', ' existing-id ');
      expect(await appDb.getOrCreateBrowserId()).toBe(' existing-id ');
      expect(uuid).not.toHaveBeenCalled();
      await appDb.setSetting('player.browser_id', '');
      const defaultAppDb = makeAppDb(true);
      await defaultAppDb.init();
      expect(await defaultAppDb.getOrCreateBrowserId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    } finally { db.close(); }
  });

  it('defaults the profile and persists trimmed DJ name and all valid environments across reopen', async () => {
    const { appDb, db, makeAppDb } = await createAppDb();
    try {
      expect(await appDb.getPlayerProfile()).toEqual({ djName: '', defaultPlayEnv: '' });
      for (const defaultPlayEnv of ['AC', 'INF', ''] as const) {
        await appDb.setPlayerProfile({ djName: '  DJ テスト  ', defaultPlayEnv });
        const reopened = makeAppDb();
        await reopened.init();
        expect(await reopened.getPlayerProfile()).toEqual({ djName: 'DJ テスト', defaultPlayEnv });
        expect(await appDb.getSetting('player.dj_name')).toBe('DJ テスト');
        expect(await appDb.getSetting('player.default_play_env')).toBe(defaultPlayEnv);
      }
      await appDb.setPlayerProfile({ djName: '  ', defaultPlayEnv: '' });
      expect(await appDb.getPlayerProfile()).toEqual({ djName: '', defaultPlayEnv: '' });
    } finally { db.close(); }
  });

  it.each(['ac', ' AC ', 'OTHER', null, undefined, 1])('normalizes corrupt environment %s on read and rejects it on write', async (value) => {
    const { appDb, db } = await createAppDb();
    try {
      await appDb.setPlayerProfile({ djName: 'Original', defaultPlayEnv: 'INF' });
      await expect(appDb.setPlayerProfile({ djName: 'Changed', defaultPlayEnv: value as PlayerPlayEnv })).rejects.toThrow('defaultPlayEnv');
      expect(await appDb.getPlayerProfile()).toEqual({ djName: 'Original', defaultPlayEnv: 'INF' });
      if (value !== null && value !== undefined) await appDb.setSetting('player.default_play_env', String(value));
      else db.run(`DELETE FROM app_settings WHERE key = 'player.default_play_env'`);
      expect((await appDb.getPlayerProfile()).defaultPlayEnv).toBe('');
    } finally { db.close(); }
  });

  it('rolls back profile changes if persistence fails', async () => {
    const { appDb, db } = await createAppDb();
    try {
      await appDb.setPlayerProfile({ djName: 'Original', defaultPlayEnv: 'AC' });
      db.exec(`CREATE TRIGGER fail_profile BEFORE INSERT ON app_settings
        WHEN NEW.key = 'player.default_play_env' BEGIN SELECT RAISE(ABORT, 'write failed'); END;`);
      await expect(appDb.setPlayerProfile({ djName: 'Changed', defaultPlayEnv: 'INF' })).rejects.toThrow('write failed');
      expect(await appDb.getPlayerProfile()).toEqual({ djName: 'Original', defaultPlayEnv: 'AC' });
    } finally { db.close(); }
  });
});
