# Phase 1 PR-2: D1 / R2 / Wrangler foundation

This execution plan is an artifact included in this implementation branch. The dispatched Phase 1 / PR-2 task is the implementation contract; the approved design specification section 2.1 is the schema source of truth.

BASE_SHA: de82f51697c6fee2869189afb947575b8e663415

## Purpose and scope

Prepare the public-catalog Worker for Score Attack with the exact three-table D1 schema, environment-specific R2 bindings, local secret placeholders, and independently validated Score Attack configuration.

Non-goals: implementing `/api/sa/*`, changing public catalog routes/CORS/no-store/rate limits, changing other packages, updating dependencies or the lockfile, deploying, remote Cloudflare operations, secret registration, push, or PR creation.

## Changes and affected files

- `packages/public-catalog-api/migrations/0003_score_attack_core.sql`: copy the design section 2.1 DDL with its three tables, four indexes, UNIQUE, CHECK, and cascading foreign keys. Leave migrations 0001/0002 untouched.
- `packages/public-catalog-api/wrangler.jsonc`: add EVIDENCE_BUCKET and OCR variables at top level and in staging/production; preserve all existing configuration.
- `packages/public-catalog-api/.dev.vars.example` and `.gitignore`: dummy secret placeholders and ignore rules with a sample-file exception.
- `packages/public-catalog-api/src/env.ts`: optional bindings for existing callers, required ScoreAttackEnv, ScoreAttackConfig, and parseScoreAttackConfig. Missing required bindings/secrets and invalid explicit model/timeout values throw field-specific errors; omitted model/timeout use the contracted defaults.
- `packages/public-catalog-api/test/env.test.ts`: normal, default, missing/blank secret, and invalid timeout/model coverage.
- This task artifact: execution plan and final validation evidence.

## Impact and compatibility

Affected layers: public-catalog-api D1 schema, Wrangler resource configuration, environment parsing, and unit tests only. New D1 tables do not change existing catalog data or schema. Optional environment fields preserve current catalog callers/tests; the new parser is not invoked by existing routes. Existing users, PWA, startup, local OPFS storage, imports/exports, and Web Locks are unaffected. Local D1/R2 state and build output remain ignored.

## Validation

- [x] Confirm clean starting tree and the specified BASE_SHA; rename the initial branch in place.
- [x] Compare the approved design section 2.1 and existing package configuration.
- [x] Implement only the listed files and inspect the diff/UTF-8 without BOM/LF.
- [x] Run Node 22.23.4 package lint, build, and all tests with pnpm.
- [x] Apply migrations with `wrangler d1 migrations apply iidx-public-catalog --local` and enumerate sqlite_master to verify the three tables/four indexes alongside existing tables.
- [x] Verify schema constraints, cascading deletes, and preservation of an existing catalog record locally.
- [x] Start `wrangler dev --local --port 8799`, confirm local DB/EVIDENCE_BUCKET bindings, request `/api/public-tournaments`, and stop the complete process tree.
- [x] Confirm `.dev.vars`/`.wrangler` remain ignored and untracked; inspect staged diff before each commit. Final clean-tree read-back is performed after the implementation commit.

## Rollback

Revert the code/config commit before enabling Score Attack routes. No remote state is changed by this task. Applied additive D1 tables can remain unused when reverting Worker code; never drop populated tables as part of automatic rollback. Disposable local validation state can be recreated without affecting catalog source or remote resources.

## Commit plan

1. `docs: plan score attack D1 and Wrangler foundation`: this pre-implementation execution plan.
2. `feat(public-catalog-api): add score attack D1 and R2 foundation`: schema, Wrangler configuration, sample secrets, environment parser/tests, and recorded validation results, after local checks pass.

Dependency setup, if needed, uses the existing frozen lockfile and does not change dependency declarations or committed generated files.

## Validation evidence

All package commands used Node 22.23.4 through Volta and the installed Wrangler 4.83.0; the existing frozen lockfile was retained.

```sh
volta run --node 22.23.4 pnpm install --frozen-lockfile
volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api lint
volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api build
volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api test
volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api exec wrangler types ./dist/worker-configuration.d.ts --include-runtime false
volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api exec wrangler d1 migrations apply iidx-public-catalog --local
volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api exec wrangler d1 execute iidx-public-catalog --local --command "SELECT name, type FROM sqlite_master WHERE type IN ('table','index') ORDER BY type, name;"
volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api exec wrangler dev --local --port 8799 --var RATE_LIMIT_SALT:local-smoke-dummy-salt --show-interactive-dev-session=false
```

- Lint/build passed; all 46 tests passed (21 environment tests plus 25 existing catalog/delete tests).
- Migrations 0001, 0002, and 0003 all applied successfully to the local D1 database. sqlite_master confirmed `tournaments`, `tournament_songs`, `submissions`, `idx_sa_tournaments_dates`, `idx_sa_tournament_songs_tid_order`, `idx_sa_submissions_ranking`, and `idx_sa_submissions_admin_review`; existing public tables/indexes remained present.
- An additional Python sqlite3 in-memory migration check seeded a catalog record under migrations 0001/0002 before applying 0003. Its contents and existing schema were preserved. It rejected 24 CHECK/foreign-key/duplicate violations and verified nullable/boundary values, same-browser UPSERT, song/submission cascade, tournament/song/submission cascade, and an empty foreign_key_check result.
- Type generation confirmed DB and EVIDENCE_BUCKET for top-level, staging, and production. Output was written only to ignored dist, not committed.
- Runtime log: `env.DB (...) D1 Database local` and `env.EVIDENCE_BUCKET (iidx-sa-evidences-local) R2 Bucket local`; model and timeout were recognized as local variables. The salt supplied on the command line was a dummy test value.
- GET `http://127.0.0.1:8799/api/public-tournaments` with the allowed Origin returned 200, `{"items":[],"nextCursor":null}`, `Cache-Control: no-store`, and `Access-Control-Allow-Origin: https://tts1374.github.io`.
- Sent Ctrl+C to the dev session, confirmed exit, no remaining Wrangler/workerd processes for this worktree, and no listener on port 8799.
- Verified ignore rules for `.dev.vars`, `.dev.vars.local`, and `.wrangler` with the `.dev.vars.example` exception. No actual secret file was needed. Modified text files were normalized to UTF-8 without BOM/LF; `.gitignore` previously had a BOM.

Configuration syntax was cross-checked against the installed Wrangler schema/help and the official [configuration reference](https://developers.cloudflare.com/workers/wrangler/configuration/) and [D1 command reference](https://developers.cloudflare.com/d1/cli-commands/).

Contract deviations: none. Staging/production bucket provisioning, lifecycle configuration, real secrets, remote migration, and deployment remain outside this task and were not performed. Existing placeholder D1 IDs remain unchanged.

Workflow retrospective: no new recurring decision issue was observed; no skill changes are needed.
