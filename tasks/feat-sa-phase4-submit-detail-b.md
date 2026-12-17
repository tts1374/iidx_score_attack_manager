# PR-10 B implementation

BASE_SHA: e793622d0ba9fdd4774d6f4f4bb44113f3a216ad

Owner contract: dispatched B plan, candidate A 1440px/0.85, B-1 one mismatch reread, alpha classification. Merge origin/main 570492b normally before implementation (completed without conflicts).

Scope: shared classifier/nullable submission records; OCR confidence and isolated mismatch retry; D1 migration 0004 preserving rows and constraints; submission/review/results contracts; online draft form/store/detail badges; symmetric locales and tests; image/sample defaults. Preserve packages/db, user_version, def_hash, offline UI and behavior. No new dependencies or push/PR/deployment.

Design: keep the exact encoded image bytes for reading and submission. Store versioned tier metadata; conservatively sanitize legacy or unsafe readings to image-only drafts. Tier 3 clears all score and judge values. API approval always requires a bounded non-null score; image-only records remain under review until organizer input. The shared classifier is the single source of tier selection.

Validation: all four root checks under Volta Node 22.23.4, sample-script tests, real local Wrangler migration application, tier/nullable boundary tests and 12 real-browser light/dark comparisons at 375x812. UTF-8 no BOM/LF and scoped diff review. Human approval of new screens remains separate from captures.

Commit units: normal main merge; shared/API and migration contract; online UI/defaults/tests/docs integration (may be combined if necessary to maintain a buildable contract). Rollback requires reverting consumers before shared changes; nullable D1 records cannot be reverted to NOT NULL until repaired, so migration rollback is forward repair rather than destructive table replacement.

Results: all root checks pass under Node 22.23.4: 56 files / 1,076 tests (shared 177, pwa 49, db 76, API 335, web-app 439), plus 19 sample-script tests. Local Wrangler applied migrations 0001–0004 successfully; subsequent local listing confirms no pending migrations. The SQLite integration tests also migrate an existing submission and verify its data, named indexes, unique upsert and foreign-key relationships.

The frontend uses read-only score cards for all outcomes. Provisional results offer a reread/retake menu; image-only results recommend image replacement and clear all numeric defaults. Detail badges use the existing ChartCard note slot (widened to ReactNode) so they remain inside each card without changing offline markup. Exact upload-byte binding is preserved. Legacy unverified drafts conservatively load as image-only; verified signed drafts retain their values.

Source audit confirms UTF-8 no BOM/LF, unchanged pre-BASE translation values, aligned placeholders and no implementation terms in UI. Packages/db, pwa and lockfile remain unchanged. Actual-component Chromium captures use real SQLite/OPFS and controlled API replies; the final 12 comparison PNGs and their absolute paths, widths/console results and final commit SHA are reported under ignored `.tmp_codex/pr10-b-screenshots/`. New screen approval and production deployment are separate steps.

Follow-up migration is forward-only for image-only records: deployment must apply the nullable migration/API before the web client begins sending null scores. Existing numeric submissions remain compatible. No real Gemini benchmark or production data operation was performed; B-1 transport/prompt and recovery are verified by mocked provider tests. Temporary capture harness corrections were needed to pin the preceding draft reader for BEFORE screens; product failures and harness limitations are distinguished in the local report.
