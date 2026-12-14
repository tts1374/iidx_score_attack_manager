# Phase 4 PR-9 execution plan

Implementation branch artifact for the dispatched PR-9 contract (SettingsPage and CreateTournamentPage).

BASE_SHA: b785555f21d97bed68661e3d092c35f8d48cd686

## Purpose and boundaries

Connect player settings and optional online tournament creation to existing services and DB v5 columns. Preserve the existing cards, three-step wizard, CSS, date and chart controls, and local creation behavior.

Non-goals: redesign, other pages, shared/PWA/public API changes, schema/version/hash changes, dependencies, push and PR creation. Owner approval of comparison screenshots remains required.

## Scope and impact

- DB: models, create/list/detail reads and writes, focused compatibility tests; no migration or DDL changes.
- Web app: SettingsPage, creation draft and wizard, App wiring, completion dialog, ja/en/ko keys and tests.
- Existing local data and local creation remain compatible. Online creation calls the API before local persistence; API failure leaves no local online tournament.
- PWA, startup and Web Locks are untouched. The admin token is persisted in the existing v5 field; transient dialog state is cleared on close.
- Untracked screenshot tooling and before/after PNGs remain under ignored `.tmp_codex/`.

## Commit sequence

1. DB v5 metadata read/write connection and compatibility tests, with this plan.
2. Player settings, optional online wizard and completion flow, translations and focused tests.
3. Validation record and screenshot evidence references after full checks.

## Validation and rollback

Verify defaults and online metadata round trips, draft restoration/limits, profile save/copy feedback, OFF/ON wizard states, API failure and completion copies. Run Node 22.23.4 version sync, recursive lint/test/build, diff/encoding checks, mobile 375x812 before/after captures and light/dark inspection. Revert these commits to roll back; existing schema and local data remain readable.

## Checklist

- [x] Contract, base and branch checked; clean initial status.
- [x] Direct scope identified.
- [x] DB implementation and tests.
- [x] Web implementation and tests.
- [x] Full validation and compatibility regression checks.
- [x] Before/after screenshot evidence and agent visual review.
- [x] Final validation record and clean committed status.
- [ ] Owner screenshot approval and Neon review (follow-up gate; no push/PR authorized).

## Validation record

All required commands passed using Node 22.23.4 and pnpm 10.0.0:

- `volta run --node 22.23.4 pnpm run sync:versions:check`: versions synchronized.
- `volta run --node 22.23.4 pnpm -r lint`: all packages passed.
- `volta run --node 22.23.4 pnpm -r test`: shared 163, db 70, pwa 49, public-catalog-api 318, web-app 403 tests passed (1,003 total).
- `volta run --node 22.23.4 pnpm -r build`: all packages passed.
- Focused DB tests/lint and 65 focused web tests also passed; App orchestration suite passed 19 tests.
- `git diff --check` and task-file UTF-8/no BOM/LF checks passed. No schema, version, hash calculation, dependency, CSS or non-scope page implementation changed.

Real Chromium 375x812 captures are under ignored `.tmp_codex/pr9-screenshots/`. Baseline App/Settings/wizard/draft sources were read with `git show` from the fixed BASE_SHA, using unchanged styles and theme. Both sides use the same deterministic service fixtures; API credentials are synthetic. These are actual browser renders and interactions, with simulated services rather than a live API/OPFS deployment.

Required labeled side-by-side images:

- `compare-settings.png`
- `compare-create-off.png`
- `compare-create-on-step0.png`
- `compare-create-on-step1.png`
- `compare-create-complete-dialog.png`

Matching `-dark.png` variants and additional `compare-create-on-step2.png` / `compare-create-on-step2-dark.png` are available. Settings details remain collapsed; OFF retains all original fields/controls with only the required switch insertion; ON shows organizer/rules, rule selection and notes/MAX/AAA; the completion dialog shows all three copy actions. Light/dark contrast and wrapping were inspected, every captured page had document width 375px, and browser page errors were empty. Closing the dialog reached tournament detail with zero token fields and zero dialogs remaining.

Residual limits: no live API/OPFS end-to-end call was made. If remote creation succeeds and subsequent local persistence fails, a remote tournament may remain; this contract has no compensating deletion/recovery operation. PR-10/PR-11 must consume the returned optional remote IDs/rules/notes and player profile without changing this creation contract. Owner visual approval is pending, so screen acceptance and publication are not claimed.

At final inspection, the local `origin/main` reference was `6fb7a077f90d35a191496aac2261ca682e5c238c`; this branch and all BEFORE captures intentionally keep the requested BASE_SHA. No rebase/merge was performed.

Retrospective: corrected a test expectation that omitted UUID from the existing definition hash, normalized patch-tool CRLF before delivery, and refined only the new dialog's mobile margin after visual inspection. No reusable policy change was needed; existing encoding and screenshot checks detected these issues.
