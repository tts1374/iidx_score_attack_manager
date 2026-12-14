import {
  AppDatabase,
  OpfsStorage,
  RuntimeClock,
  SongMasterService,
  SqliteWorkerClient,
  createSqliteWorkerClient,
} from '@iidx/db';
import type { CreateSqliteWorkerClientOptions, IdFactory } from '@iidx/db';

import { FetchPublicCatalogClient, type PublicCatalogClient } from './public-catalog-client';
import { resolvePublicCatalogRuntimeConfig } from './public-catalog-config';
import { resolveSongMasterRuntimeConfig } from './song-master-config';
import { FetchScoreAttackClient, type ScoreAttackClient } from './score-attack-client';

export interface AppServices {
  sqliteClient: SqliteWorkerClient;
  opfs: OpfsStorage;
  appDb: AppDatabase;
  songMasterService: SongMasterService;
  publicCatalogClient: PublicCatalogClient;
  scoreAttackClient: ScoreAttackClient;
}

export interface AppServiceOverrides {
  sqliteClient?: SqliteWorkerClient;
  opfs?: OpfsStorage;
  appDb?: AppDatabase;
  songMasterService?: SongMasterService;
  publicCatalogClient?: PublicCatalogClient;
  scoreAttackClient?: ScoreAttackClient;
  clock?: RuntimeClock;
  idFactory?: IdFactory;
  fetchImpl?: typeof fetch;
}

export async function createAppServices(overrides: AppServiceOverrides = {}): Promise<AppServices> {
  const workerUrl = `${import.meta.env.BASE_URL}sqlite/sqlite3-worker1.mjs`;
  const songMasterConfig = resolveSongMasterRuntimeConfig(import.meta.env);
  const publicCatalogConfig = resolvePublicCatalogRuntimeConfig(import.meta.env);

  const sqliteClient =
    overrides.sqliteClient ??
    (await createSqliteWorkerClient(
      {
        worker: new Worker(workerUrl, { type: 'module' }),
      } satisfies CreateSqliteWorkerClientOptions,
    ));
  const opfs = overrides.opfs ?? new OpfsStorage();
  const appDb =
    overrides.appDb ?? new AppDatabase(sqliteClient, opfs, overrides.clock, overrides.idFactory);

  await appDb.init();

  const songMasterOptions = {
    latestJsonUrl: songMasterConfig.latestJsonUrl,
    sqliteBaseUrl: songMasterConfig.sqliteBaseUrl,
    requiredSchemaVersion: songMasterConfig.requiredSchemaVersion,
    ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}),
  };

  const songMasterService =
    overrides.songMasterService ??
    new SongMasterService(appDb, sqliteClient, opfs, songMasterOptions);
  const publicCatalogClient =
    overrides.publicCatalogClient ??
    new FetchPublicCatalogClient(publicCatalogConfig, overrides.fetchImpl);

  return {
    sqliteClient,
    opfs,
    appDb,
    songMasterService,
    publicCatalogClient,
    scoreAttackClient: overrides.scoreAttackClient ?? new FetchScoreAttackClient(publicCatalogConfig, overrides.fetchImpl),
  };
}
