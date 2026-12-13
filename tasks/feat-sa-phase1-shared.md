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
- [x] Run new and existing shared tests, lint, and recursive build.
- [x] Review scope/encoding and commit locally (contracts/helpers first; tests and this evidence second).

## Validation results

- `volta run --node 22.23.4 pnpm --filter @iidx/shared lint`: passed.
- `volta run --node 22.23.4 pnpm --filter @iidx/shared test`: passed, 5 files / 163 tests (132 new, 31 existing).
- `volta run --node 22.23.4 pnpm -r build`: passed for shared, pwa, public-catalog-api, db, and web-app. Vite reported a non-blocking chunk size warning.
- `git diff --check` and staged diff checks: passed. Only the four planned files changed; no dependency, lockfile, existing contract, or generated output changes.
- Strict UTF-8 decoding, no BOM, and LF checked for all four files. The existing barrel file used CRLF in the initial working copy and was written with LF as required; its Git diff remains a single added export.

## Contract decisions and remaining limits

- `calculateDiffFromAbove` takes a discriminated object: EX uses `myScore` / `aboveScore`; BP uses `myMiss` / `aboveMiss`. The absent predecessor is explicitly `null` for the first entry. Callers own sorting/ranking and must omit entries without a BP from BP comparisons.
- Grade thresholds use ceilings of MAX times 8/9 through 2/9 for AAA through E; lower values are F, following the specified AAA–F union.
- Reference calculations accept positive integer notes, including aggregate totals above 5000; the submission guard independently restricts per-chart notes to 1..5000. Missing/invalid reference notes return null.
- No requirement deviations. The API transport, signed OCR token checks, authorization, persistence, and integration flows are future phases and were not runtime-tested here.
- During validation, the malformed-input test needed an explicit cast through unknown for TypeScript strictness. This was corrected before the passing runs; no workflow/skill update is needed for this local test authoring correction.
