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
- [ ] DB implementation and tests.
- [ ] Web implementation and tests.
- [ ] Full validation and compatibility regression checks.
- [ ] Before/after screenshot evidence and visual review.
- [ ] Final validation record and clean committed status.

## Validation record

Pending implementation.
