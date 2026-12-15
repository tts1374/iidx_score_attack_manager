# Phase 3 PR-7: submissions and results API

Implementation artifact bundled with this branch; contract: dispatched Phase 3 PR-7 task.

BASE_SHA: 4caf05840f8564e093171c75552607db99843818

## Goal and scope

Implement submission UPSERT, organizer-only R2 images, review and approved-only rankings in `packages/public-catalog-api`, and wire the existing OCR handler through its router. Preserve shared DTOs, existing public catalog routes and PR-5/PR-6 behavior.

No shared/db/web-app/pwa, migrations, deployment configuration, dependency changes, real Gemini requests, remote Cloudflare operations, push or PR creation.

## Design and impact

- API entrypoint passes optional execution context; router retains origin validation and no-store CORS responses.
- Repository adds atomic conflict updates preserving submission ID/time, resets review state and returns replaced image metadata. Use a D1 transactional batch to snapshot the old image before UPSERT.
- Submission handler validates bounded multipart input and shared numeric bounds before R2/D1 writes. Only an exact signed OCR result can auto-approve. Evidence settings do not require Gemini credentials.
- Conditional R2 creation prevents same-millisecond uploads from overwriting each other; collisions advance the key timestamp by 1 ms, bounded to eight attempts. A failed database replacement cannot delete the original evidence. See [R2 conditional operations](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#conditional-operations).
- Explicit response allowlists prevent browser IDs and storage/credential details from escaping admin/results DTOs.
- Results sort EX descending or BP ascending then EX descending; equal EX scores or equal BP+EX scores share competition rank, arrival orders tied entries. Equal BP produces zero BP difference even when EX breaks the rank tie.
- Overall ties use total EX and participation count; arrival orders equivalent totals. Missing notes propagate null reference scores.
- Affected layers: API routing, D1 repository, local R2 evidence, tests. Existing data/schema remain compatible; no PWA, local persistence, startup or Web Locks changes.

## Intended files

`src/index.ts`, `src/sa/{router,repository,submissions,results}.ts`, a small shared API request utility if needed, `test/sa-submissions-results.test.ts`, existing repository mocks where required, local smoke script, this plan (all source paths relative to `packages/public-catalog-api`).

## Commit plan

1. Implement repository/handlers/router with contract tests and local D1/R2 smoke; include this execution and validation artifact in the same logical feature commit.

## Verification

- [x] Baseline clean and SHA confirmed; branch renamed to `feat/sa-phase3-submissions-results-api`.
- [x] Design and affected layers identified.
- [x] Implement five endpoint families and OCR wiring.
- [x] Unit tests: guard branches, bounded input, UPSERT cleanup, auth isolation, review and ranking privacy/ties/nulls.
- [x] Node 22.23.4 package lint/test/build and root sync:versions:check.
- [x] Wrangler local D1 migrations 0001-0003 + R2 end-to-end smoke; clean server shutdown.
- [x] Diff, UTF-8 without BOM/LF, local commit and clean status (final SHA reported in worker delivery).

## Rollback

Revert the single feature commit. No migration or deployment change is needed; existing rows and R2 keys stay compatible. Evidence deletion is best effort; failed database writes clean up newly uploaded evidence.

## Validation results and handoff

Branch: `feat/sa-phase3-submissions-results-api`. Changes are limited to the API package and this plan.

Commands (run from repository root, synthetic local settings only):

```text
volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api lint
volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api test
volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api build
volta run --node 22.23.4 pnpm run sync:versions:check
volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api exec wrangler d1 migrations apply iidx-public-catalog --local --persist-to ../../.tmp_codex/sa-pr7-smoke
volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api exec wrangler dev --local --persist-to ../../.tmp_codex/sa-pr7-smoke --ip 127.0.0.1 --port 8797 --inspector-port 0 --var ALLOWED_ORIGINS:http://localhost:4173 --var RATE_LIMIT_SALT:local-smoke-salt --var OCR_SIGNING_SECRET:local-smoke-signing --show-interactive-dev-session=true
volta run --node 22.23.4 node packages/public-catalog-api/scripts/smoke-sa-submissions.mjs
git diff --check
```

Results: package lint/build pass; 7 Vitest files / 318 tests pass (65 new contract tests); version synchronization passes; all three migrations applied locally. Test harness executes production repository SQL against Node 22's built-in SQLite with the unmodified migration. Its experimental SQLite warning is expected; no dependency was added.

Runtime smoke: Wrangler 4.83.0 / workerd with actual local D1 and R2 bindings, without `GEMINI_API_KEY`. EX/BP mixed tournament creation 201; both manual submissions 201/needs_review; private results 403/RESULTS_NOT_PUBLIC; admin list 200 with global counts; evidence image bytes 200 with admin token and 403 without; both reviews 200; private admin preview 200; settings publication 200; public results 200 with correct EX/BP and overall aggregation and no raw browser identity/image URL; repeat submission 200/isUpdated with preserved ID/initial time and cleared review; old image 404/IMAGE_EXPIRED and new image 200. Shared text sample is `EX SCORE 3512 (MAX-488 / AAA-44)`.

Final dev session exited using Wrangler's `x` command with `Shutting down local server...` and exit 0; port 8797 was checked closed. The earlier noninteractive dev session did not respond to console interrupts on Windows, so its verified process tree was stopped before repeating the final smoke with interactive exit enabled. No smoke server remains.

Resolved verification issues: Vite 5 did not recognize the newer `node:sqlite` builtin; `createRequire` now loads it without changing dependencies. The initial smoke asserted raw browser UUID absence from admin evidence URLs, which conflicts with the required R2 key/URL format; it now verifies admin DTO field exclusion and full public-result privacy separately.

## Phase 4 contract notes and remaining limits

- Submission multipart fields are `image` and a JSON-string `payload`; UUID `X-Browser-Id` is required. Only exact signed, unedited OCR numbers auto-approve; `playEnv`/`playOption` changes do not invalidate the token. Manual/provider-429 submissions remain needs_review.
- Evidence URLs always require `X-Admin-Token`, including an origin allowed by CORS. Fetch with the header and render a Blob URL in the frontend. The prescribed key embeds browser UUID in the organizer-only evidence URL; no independent browser ID field is returned. Public results omit raw UUIDs, keys, URLs and credentials completely. Treat evidence URLs as organizer information and do not copy them to public sharing.
- Image absence is 404/IMAGE_EXPIRED; image authorization failures are uniformly 403. Admin list/review failures use 401; unpublished result access uses 403/RESULTS_NOT_PUBLIC except valid-admin preview.
- Competition ranks use 1,1,3; EX ties compare EX, BP ties compare BP+EX. Equal BP with unequal EX is ordered/ranked by EX but BP difference is 0. Arrival orders equal performance. Overall sorts total EX, participation, latest submission time.
- Organizer numerical corrections clear `ocrVerified`; `reviewedAt` records the review and `updatedAt` retains the player's submission time for arrival ranking. Resubmission clears organizer review and recalculates status.
- Null notes yield null MAX/AAA/grade and propagate to overall totalNotes/maxDiff only for that participant's submitted songs. One-song participation is included.
- Cleanup is best effort as requested; interrupted uploads or failed cleanup may leave objects for the existing bucket lifecycle. Eight simultaneous key collisions fail safely without overwriting evidence. Remote deployment, real Gemini behavior and frontend use remain outside this local task.
- Reflection: corrected the test runner compatibility and admin-URL privacy assumption, and added a same-millisecond rollback regression. No execution-skill changes are needed; repository/user scope and prescribed URL contract already cover the relevant decisions.
