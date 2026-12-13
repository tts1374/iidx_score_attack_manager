# Phase 1 / PR-3: Local SQLite v5

This execution artifact ships with the implementation branch.
Contract: dispatched Phase 1 / PR-3 task, design_spec.md §2.2 and implementation_plan.md Phase 1 / PR-3.
BASE_SHA: de82f51697c6fee2869189afb947575b8e663415

## Purpose and changes

Extend the local DB to v5 without losing v4 records. Add remote tournament/song identifiers, admin token, chart rule and notes columns through the existing idempotent ALTER pattern. Expose optional chart notes from song master, normalized to a positive integer or null. Persist browser ID and player profile using the specified player.* settings keys.

## Non-goals and impact

Only packages/db and this artifact change. No shared, API, web-app, PWA, dependencies, lockfile, def_hash, import/export format, Web Locks, startup or OPFS persistence changes. Existing callers remain compatible through optional notes fields. Existing stored tournament/evidence data is preserved; new rule_type defaults to ex_score.

## Files

- packages/db/src/schema.ts: v5 DDL and migration.
- packages/db/src/models.ts: optional notes and player types (index.ts already exports models).
- packages/db/src/app-db.ts: notes queries and player settings methods.
- packages/db/test/schema.test.ts and related app-db tests: real SQLite migration, notes and profile boundaries.

## Verification

- New schema version/columns and v4 migration with tournament/chart/evidence records, repeated migration and rule constraints/backfill.
- Notes positive integer, missing/null/invalid boundaries in both queries.
- Browser ID creation, persistence and reuse; profile defaults, read-back, trim and invalid environment rejection.
- Node 22.23.4 via Volta: db lint, db test, recursive build, web-app test.
- Review scoped diff, UTF-8 without BOM and LF; no generated outputs committed.

## Rollback

Revert application commits if needed; retain additive v5 columns and existing data. No destructive down-migration. Back up persistent data before any operational downgrade; automatic downgrade is outside this task.

## Commit split plan

1. Plan artifact, v5 schema and real migration tests.
2. Optional notes types/queries, player settings methods and related tests; record final validation in this artifact.

## Progress

- [x] Contract and impact checked; starting tree clean and base SHA matched.
- [x] Schema and migration validated.
- [x] Queries and settings validated.
- [x] Required regression commands and final diff reviewed (default web-app execution caveat below).

## Results

Branch: feat/sa-phase1-db-v5. Local commits only; push and PR creation await the coordinator's further instruction.

Changed files: this artifact, src/schema.ts, src/models.ts, src/app-db.ts, test/schema.test.ts, test/app-db-song-title.test.ts, and new test/app-db-player-profile.test.ts under packages/db (source/test paths relative to that package).

- `volta run --node 22.23.4 pnpm --filter @iidx/db lint`: passed.
- `volta run --node 22.23.4 pnpm --filter @iidx/db test`: passed, 6 files / 68 tests.
- `volta run --node 22.23.4 pnpm -r build`: passed across all workspace packages; Vite reported its large-chunk warning.
- `volta run --node 22.23.4 pnpm --filter @iidx/web-app test`: initial run failed 17 tests in main.test.tsx/main.consent.test.tsx while build ran concurrently; subsequent run after build failed only the first consent test (5-second timeout), 337/338 passed.
- `volta run --node 22.23.4 pnpm --filter @iidx/web-app test --maxWorkers=2 --minWorkers=1`: passed all 26 files / 338 tests, including both startup suites. No test or timeout configuration was changed. This bounds parallel execution as a validation workaround; the exact default command was not green. Both affected suites mock @iidx/db and app services.
- Actual SQL.js v4 tables with tournament/chart/evidence records migrated twice: version 5, new nullable columns, default ex_score, original values/IDs/publication/evidence state preserved, no foreign-key violations. A partially upgraded rule column with NULL/blank values is backfilled while miss_count is retained; new schema rejects invalid/null rules.
- Browser ID persisted and reused across AppDatabase instances; UUID v4 default exercised. Profile values persisted across instances; invalid environment writes leave original profile intact; simulated storage failure rolls back both profile values.
- Notes tested through both queries, including positive integer/numeric string and missing/null/zero/negative/fractional/invalid/nonfinite/boolean/unsafe integer values.
- Scoped diff/check and byte checks passed: only packages/db and this artifact, UTF-8 without BOM and LF, no generated files or lockfile changes.

## Contract differences and residual risk

Implementation scope matches the dispatch. The exact default web-app command has a load-sensitive timeout; the complete suite passes with bounded parallelism as recorded above, so review must retain that caveat. Browser OPFS restart/manual testing was not performed: persistence logic is unchanged and settings/migration checks use real in-memory SQLite with AppDatabase reinitialization. The external design copy became unavailable at its supplied path on reread; the dispatch's explicit schema and player.* key contract was followed.

Retrospective: parallel full build/test execution increased startup-test timing failures; bounded test workers resolved them without product changes. No new repository workflow or skill edits are needed within this DB-only task.
