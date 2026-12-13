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
- [ ] Schema and migration validated.
- [ ] Queries and settings validated.
- [ ] Required regression commands and final diff reviewed.
