# Phase 4 PR-10: local score drafts and detail submission

Implementation artifact, included in the implementation branch. Contract: dispatched PR-10 task (2026-12-15).

BASE_SHA: 3b54b23e3648dde6eed5125f2342cd128d0c306f
Branch: feat/sa-phase4-submit-detail

## Design and scope

- Preserve the existing overview/picker/preview, summary, chart list and fixed footer structures. Offline tournaments keep their current immediate-save and share flow.
- Add one online confirmation section after the preview. Automatically read the separately encoded upload image, keep verified scores read-only, allow manual entry for unverified readings, and save locally without submitting. Verified results that appear incorrect are submitted as shown and referred to the organizer for correction and approval.
- Keep the exact encoded upload bytes and draft metadata together in a versioned OPFS document, bound to evidence SHA-256 and update sequence. Validate this binding and upload hash on every read; deletion/replacement invalidates old drafts. No DDL, user_version or def_hash changes.
- Online submission status belongs to the draft; OS image sharing continues using needs_send. Neither action changes the other's state. Submit sequentially, persist each success immediately, retain failures for retry.
- Keep API errors in plain translated language and add only missing symmetric ja/en/ko keys.
- DJ NAME is 1–12 Unicode code points after trimming, per the coordinator's corrected contract. Reuse the existing required/limit messages.

## Intended files and affected layers

- web-app pages: SubmitEvidencePage.tsx and TournamentDetailPage.tsx, with focused tests.
- web-app services: a testable OPFS score-draft service and online form/submission helpers if needed.
- web-app locale JSON: ja/en/ko, additions only.
- This task artifact and relevant specification clarification only where required.
- db `app-db.ts`: remove the associated `.submission` document on replacement/deletion/expiry/missing-file reconciliation. Re-registering a deleted identical image gets a fresh update sequence so old tokens cannot be revived; add focused lifecycle tests. This necessary scope expansion does not change DDL or API contracts.
- Existing shared APIs are consumed without changes. No PWA/startup/lock/public-catalog-api changes.

Data impact: additive device-local drafts and encoded images only. Existing evidence remains JPEG for preview/sharing. Existing tournaments and stored evidence remain compatible.

## Validation

Owner review follow-up (A), revision base `72ea4241ca915f888c4578fd37d4bc15e75b9585`: derive the score lock directly from verified status, signed reading and manual-edit state; provide organizer-correction guidance while retaining metadata edits, rereading, image replacement and unverified manual entry. Scope: ScoreDraftForm, its page tests, symmetric locale additions, this artifact and the PR-10 specification paragraph. No persistence, API or footer changes. Validate with all four required Volta commands, source/locale/encoding guards and twelve refreshed comparison PNGs at the new commit. One local follow-up commit; no push/PR.

A validation repeated successfully: all four required commands pass with 1,048 tests, including 22 SubmitEvidencePage tests. Nine ja/en/ko browser interaction checks pass for verified immutability/guidance, metadata and token preservation, rereading, unverified manual entry and the existing detail flow. Each language has zero changes to pre-BASE_SHA keys and zero implementation terms; named placeholders match. Final twelve screenshot paths, viewport/console measurements, commit SHA and clean status are recorded in the A follow-up delivery report under ignored `.tmp_codex/pr10-screenshots/`.

- [x] Clean start and expected HEAD; rename Orca initial branch.
- [x] Plan before implementation.
- [x] Service tests: exact-byte roundtrip, stale/deleted evidence, corrupted draft, failed writes, independent submission status; 17 draft tests and one share-text test.
- [x] Submit tests: offline unchanged; verified scores always read-only with organizer guidance; metadata edits; unverified manual entry; fallback/retry; bounds; restore; local save only; 22 tests.
- [x] Detail tests: offline unchanged; footer actions; sequential/partial submit and resubmit retry; result link; score text; sharing state independence; 46 tests.
- [x] DB lifecycle tests: replacement, deletion, tournament deletion, expiry, missing files and identical-image re-registration; six tests.
- [x] `volta run --node 22.23.4 pnpm run sync:versions:check`: passed.
- [x] `volta run --node 22.23.4 pnpm -r lint`: passed, all five packages.
- [x] `volta run --node 22.23.4 pnpm -r test`: 55 files / 1,048 tests passed (shared 163, pwa 49, db 76, public-catalog-api 318, web-app 442).
- [x] `volta run --node 22.23.4 pnpm -r build`: passed, all five packages; non-blocking Vite large-chunk warning.
- [x] Actual Chromium 375x812 light/dark comparison screenshots (12 PNGs) in ignored `.tmp_codex/pr10-screenshots`; 24 captured states: horizontal overflow 0, console errors/warnings 0.
- [x] Nine additional ja/en/ko browser interaction checks: DJ NAME 13-code-point rejection / 12-code-point save, verified score immutability and organizer guidance, metadata/token preservation, unverified manual entry without a token, unchanged upload hash, sharing after submission, resubmission after sharing, native result-link navigation.
- [x] UTF-8 no BOM / LF, `git diff --check`, scoped diff and frozen-structure review. Final commit SHA and post-commit clean status are recorded in the local delivery report.

## Commit plan and rollback

The initial integrated flow, tests, translations and execution record are one logical commit. The owner A follow-up is a separate local commit covering the verified-score form, translations, tests and specification. Reverting that follow-up restores the preceding UI; storage and schema are unaffected. No push or PR until further instruction and screenshot approval.

## Results / remaining work

Implementation and required automatic checks are complete. Browser plugin was unavailable; cached Playwright and installed Chromium were used without dependency changes. The browser harness renders actual page components, theme and CSS with real SQLite/OPFS; reading/submission responses and OS sharing are controlled test doubles. Production services, actual destination apps and physical mobile devices were not exercised. Human screen approval remains pending; screenshot generation alone does not imply approval. PR-11 results/admin/Home implementation remains out of scope.

The twelve comparison files use the names requested in the dispatch and compare the fixed BASE_SHA with the current follow-up HEAD. The baseline has no online form or online-completion dialog: online form comparisons show its existing preview, and the completion comparison explicitly labels the baseline's existing image-share confirmation. The verified Light/Dark views show organizer-correction guidance with read-only scores, metadata fields, rereading and local saving. The frozen submit card sections, tournament summary, stylesheet and schema are checked against BASE_SHA. Pixel-comparison details and all absolute screenshot paths are recorded in the local delivery report.

Continuous browser interaction exposed a share notification covering the footer. Online notifications now appear at the top so submission remains clickable; offline notification placement is unchanged. Earlier test fixture/date expectations and strict optional-property errors were corrected before the final successful checks. No skill changes are needed: these were implementation/test fixes and a resolved dispatch-contract correction.

Local submission status represents the most recent submission response; later organizer review is not polled by PR-10. PR-11 owns the results/admin/Home screens. Screen approval and dev-lead review precede any push/PR. The remote main reference advanced during work; this branch keeps the requested fixed BASE_SHA without rebasing.

Contract correction confirmed by the coordinator: DJ NAME is 1–12 characters, counted with `Array.from(djName.trim()).length`, matching the canonical design, migration, existing submission API and Settings. The dispatch's 20-character requirement was an error. The form and persisted draft validation now enforce 1–12, reuse the existing required/limit translation keys, and test the boundary with ASCII and Unicode names. The API remains unchanged.

## Changed files

- `docs/web-app-spec.md`
- `packages/db/src/app-db.ts`
- `packages/db/test/app-db-score-draft-lifecycle.test.ts`
- `packages/web-app/src/components/ScoreDraftForm.tsx`
- `packages/web-app/src/i18n/locales/ja.json`
- `packages/web-app/src/i18n/locales/en.json`
- `packages/web-app/src/i18n/locales/ko.json`
- `packages/web-app/src/pages/SubmitEvidencePage.tsx`
- `packages/web-app/src/pages/SubmitEvidencePage.test.tsx`
- `packages/web-app/src/pages/TournamentDetailPage.tsx`
- `packages/web-app/src/pages/TournamentDetailPage.test.tsx`
- `packages/web-app/src/services/score-draft.ts`
- `packages/web-app/src/services/score-draft.test.ts`
- `packages/web-app/src/services/score-share.ts`
- `packages/web-app/src/services/score-share.test.ts`
- `tasks/feat-sa-phase4-submit-detail.md`
