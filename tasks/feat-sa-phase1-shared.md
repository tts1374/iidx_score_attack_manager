# Phase 1 / PR-1: score attack shared contracts

This is an execution plan shipped with the implementation branch, not a planning-only deliverable.

## Purpose and contract

Implement Phase 1 / PR-1 from the approved score attack design (sections 2–5) and implementation task list. Add shared DTOs, OCR arithmetic checks, submission bounds, and ranking calculations without changing existing shared exports.

BASE_SHA: de82f51697c6fee2869189afb947575b8e663415

Branch: `feat/sa-phase1-shared`

## Non-goals

No API, DB, UI, PWA, dependencies, lockfile, existing payload/public-catalog implementation, or def_hash changes. No push, PR, merge, release, or deploy.

## Changes and target files

- `packages/shared/src/score-attack.ts`: additive domain/API contracts; finite nonnegative integer OCR checks; first-guard validation with field/error details; MAX, AAA, grade, and immediate-above differences.
- `packages/shared/src/index.ts`: export the new module while preserving all existing exports.
- `packages/shared/test/score-attack.test.ts`: public-entrypoint tests for contracts and arithmetic boundaries.
- `tasks/feat-sa-phase1-shared.md`: this execution artifact and validation evidence.

## Impact

Only the shared layer changes. Existing consumers remain compatible through additive exports. No stored data, schema, import/export, Web Locks, PWA, persistence, startup, or deployed behavior changes. Public rankings have explicit DTOs without raw browser IDs or evidence image URLs. OCR arithmetic verification alone does not establish submission approval or validate signed tokens.

## Validation

- OCR: both matches, each mismatch, zero, missing/null, fractional, negative, non-finite inputs.
- Bounds: configured/missing notes, invalid notes, optional miss count, zero, exact maxima, max + 1, fractional/negative/non-finite values; verify field details.
- Calculations: missing notes, MAX/AAA differences, AAA ceiling at 2000 notes (3556), all grade thresholds, both rule types, tied values, first place.
- Run `volta run --node 22.23.4 pnpm --filter @iidx/shared lint`.
- Run `volta run --node 22.23.4 pnpm --filter @iidx/shared test`, including existing tests.
- Run `volta run --node 22.23.4 pnpm -r build` for consumer compatibility.
- Check diff scope and UTF-8 without BOM / LF for all four changed files.

## Rollback

Revert this branch's commits together. There is no migration or deployed state to undo; consumers of the new API must be reverted before removing its exports.

## Commit plan

1. Add this plan, shared types, helpers, and barrel export.
2. Add the dedicated unit tests and record completed validation in this artifact.

## Progress

- [x] Confirm clean worktree and expected base; rename initial branch.
- [x] Read governing documents, relevant design/API/ranking sections, and shared conventions.
- [x] Implement additive contracts and helpers.
- [ ] Run new and existing shared tests, lint, and recursive build.
- [ ] Review scope/encoding and commit locally.
