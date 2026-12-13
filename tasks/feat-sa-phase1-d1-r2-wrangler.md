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
- [ ] Implement only the listed files and inspect the diff/UTF-8 without BOM/LF.
- [ ] Run Node 22.23.4 package lint, build, and all tests with pnpm.
- [ ] Apply migrations with `wrangler d1 migrations apply iidx-public-catalog --local` and enumerate sqlite_master to verify the three tables/four indexes alongside existing tables.
- [ ] Verify schema constraints, cascading deletes, and preservation of an existing catalog record locally.
- [ ] Start `wrangler dev --local --port 8799`, confirm local DB/EVIDENCE_BUCKET bindings, request `/api/public-tournaments`, and stop the complete process tree.
- [ ] Confirm `.dev.vars`/`.wrangler` remain ignored and untracked; inspect staged diff before each commit and confirm a clean tree after commits.

## Rollback

Revert the code/config commit before enabling Score Attack routes. No remote state is changed by this task. Applied additive D1 tables can remain unused when reverting Worker code; never drop populated tables as part of automatic rollback. Disposable local validation state can be recreated without affecting catalog source or remote resources.

## Commit plan

1. `docs: plan score attack D1 and Wrangler foundation`: this pre-implementation execution plan.
2. `feat(public-catalog-api): add score attack D1 and R2 foundation`: schema, Wrangler configuration, sample secrets, environment parser/tests, and recorded validation results, after local checks pass.

Dependency setup, if needed, uses the existing frozen lockfile and does not change dependency declarations or committed generated files.
