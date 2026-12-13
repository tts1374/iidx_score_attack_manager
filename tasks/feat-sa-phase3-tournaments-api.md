# Phase 3 PR-5: tournament API

Implementation-branch artifact. Contract: dispatched Phase 3 PR-5 task; shared score-attack DTOs and migration 0003 are read-only authorities.

- BASE_SHA: 658d29d3a597db67710d4763cc53cba770f10166
- Branch: feat/sa-phase3-tournaments-api
- Worktree: current isolated sa-p3-tournaments-api workspace
- Request ceiling: implementation-authorized, through local commits only

## Purpose and scope

Create, retrieve and update organizer settings for score-attack tournaments. Add an isolated SA router, transactional D1 repository, hashed admin credentials and optional CORS headers argument. Preserve all existing public-catalog routing, rate limits and errors.

Affected files: public-catalog-api/src/{index.ts,cors.ts,sa/repository.ts,sa/router.ts}, public-catalog-api/test/sa-tournaments.test.ts and this artifact.

Non-goals: OCR, submissions, images, results, migrations, shared DTO changes, web-app/DB/PWA changes, remote Cloudflare, push and PR creation.

## Impact and rollback

Only the new /api/sa/* surface creates records in the existing tournaments and tournament_songs tables. Tokens are disclosed once on creation, hashes remain internal. No schema, stored-format, startup, PWA or legacy API changes. Roll back the local commits to remove the endpoints; existing table data remains intact.

## Commit split plan

1. Implement CORS extension, D1 repository, SA router and entrypoint wiring with unit/SQL coverage and this plan. Validate package lint/test/build and version sync plus local D1 runtime smoke before committing.

## Checklist

- [x] Governance, baseline and request boundary checked
- [x] Contract and affected layers identified
- [x] Implementation
- [x] Positive, boundary, authentication and SQL tests
- [x] Existing index.test.ts unchanged and passing
- [x] Local Wrangler/D1 smoke and clean stop
- [x] UTF-8 no BOM / LF and scoped diff check
- [x] Validation record (local commit follows the pre-commit scope gate)

## Validation record

All commands ran locally under Node 22.23.4 / pnpm 10.0.0. No remote Cloudflare operations, push or PR creation.

| Command | Result |
| --- | --- |
| `volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api lint` | Passed. Initial test-only Cloudflare Request generic mismatch was corrected; final lint passed. |
| `volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api test` | Passed: 5 files / 132 tests, including 67 new SA tests and all 24 unchanged index.test.ts tests. |
| `volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api build` | Passed. |
| `volta run --node 22.23.4 pnpm run sync:versions:check` | Passed: all versions synchronized. |
| `volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api exec wrangler d1 migrations apply DB --local --persist-to .wrangler/sa-pr5-smoke` | Passed: 0001, 0002, 0003 applied to isolated local state. |
| `volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api exec wrangler dev --local --persist-to .wrangler/sa-pr5-smoke --port 18788 --var RATE_LIMIT_SALT:local-smoke-salt` | Ready on loopback. The salt is a dummy local-only value. Exited with `x`, exit 0; subsequent fetch confirmed port closed. |
| `volta run --node 22.23.4 node <temporary-smoke-script.mjs>` | Passed runtime assertions described below; credential values never printed. |
| `volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api exec wrangler d1 execute DB --local --persist-to .wrangler/sa-pr5-smoke --command "SELECT (SELECT COUNT(*) FROM tournaments) AS tournament_count, (SELECT COUNT(*) FROM tournament_songs) AS song_count, (SELECT COUNT(*) FROM tournaments WHERE length(admin_token_hash) = 64 AND admin_token_hash NOT LIKE 'sa_adm_%') AS hashed_credentials_count;"` | Passed: tournament_count=1, song_count=2, hashed_credentials_count=1 after duplicate rejection. |
| `git diff --exit-code 658d29d3a597db67710d4763cc53cba770f10166 -- packages/public-catalog-api/test/index.test.ts` | Passed: existing test unchanged. |
| `git diff --check` and scoped UTF-8 fatal decode / BOM / CR checks | Passed for all six changed files. |

Runtime smoke used Origin `https://tts1374.github.io` and JSON creation with omitted ID, title `Local smoke`, hashtag `#IIDX_SMOKE`, dates 2026-12-13 through 2026-12-31 and two SP/DP songs (1000/null notes). Assertions: POST 201 with generated IDs, songOrder 0/1, 64-hex admin token and fragment URL; GET 200 with matching DTO and no credentials; authenticated PATCH 200 setting acceptance=false/public=true; duplicate POST 400 with unchanged record and two songs; incorrect token PATCH 401; OPTIONS 204 with SA headers; existing public list GET 200. The smoke script was temporary and is not a product source file.

SQL unit tests verify exact INSERT/UPDATE columns and bind values, single-batch insertion, duplicate-vs-other database failures, ordered reads, mapping and preservation of omitted settings. Local Wrangler additionally verifies the real D1 execution and duplicate batch rollback.

## Integration notes

PR-6/PR-7 can add routes inside handleScoreAttackRequest; repository retrieval exposes a separate internal record for authentication, while DTO conversion uses an explicit allowlist. No OCR file is created.

`PublicCatalogWorkerDependencies` extends `ScoreAttackDependencies`; repository/token factories and clock/UUID can be injected. Route dispatch, allowed methods and the response wrapper are local to the SA router. PR-6 can add OCR-specific dependencies and body parsing without changing the existing catalog flow; PR-7 can reuse repository/token verification and DTO conversion. SA currently reads the existing public-catalog configuration, including RATE_LIMIT_SALT; OCR credentials are not required for these endpoints.

Shared DTOs are unchanged: the create request type currently requires id, so the server explicitly handles optional wire id before constructing the shared request. Shared error codes lack METHOD_NOT_ALLOWED; HTTP 405 uses BAD_REQUEST plus Allow. Remaining validation limit: remote D1/production was intentionally not exercised. No additional skill or lessons update was needed because no reusable workflow correction emerged.
