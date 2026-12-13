# Phase 3 PR-6: OCR proxy and signed ocrToken

## Contract and execution

- Implementation-authorized, Plan Mode; this artifact ships with the implementation.
- BASE_SHA: `658d29d3a597db67710d4763cc53cba770f10166` (`origin/main` at dispatch).
- Branch: `feat/sa-phase3-ocr-api`; existing isolated Orca worktree, renamed in place.
- Contract: dispatched Phase 3 PR-6 requirements, `AGENTS.md`, `WORKFLOW.md`, `QUALITY.md`, shared score-attack types and public-catalog-api environment types.
- `scripts/verify-ocr-samples.mjs` is absent at BASE_SHA. Use the complete prompt/schema supplied in the dispatch; parity with a future Phase 2 script remains an integration check.

## Purpose and scope

Add a standalone multipart OCR handler, strict Gemini extraction validation, shared arithmetic/bounds verification, and reusable HMAC-SHA256 tokens. Only these three files may change:

- `packages/public-catalog-api/src/sa/ocr.ts`
- `packages/public-catalog-api/test/sa-ocr.test.ts`
- `tasks/feat-sa-phase3-ocr-api.md`

Non-goals: router/index/CORS/repository edits (PR-5 owns those), new dependencies, real Gemini calls, Cloudflare operations, push/PR/merge/release/deploy, other worktrees.

## Impact and compatibility

- Affected layer: public-catalog-api only, consuming existing shared and env contracts without changing them.
- Images are transient request/provider inputs; no persistence, DB schema, Web Locks, PWA, storage or startup changes.
- User outcome: verified extraction plus a 15-minute signed token, mismatch without a token, or explicit manual fallback.
- Fail closed on malformed provider output, invalid numbers, signature/payload/expiry mismatch; never return secrets or provider response bodies.
- PR-5 connects `handleScoreAttackOcrRequest(request, env, options)` after merge and supplies a validated allowed origin and optional song-notes resolver.
- PR-7 reuses `sha256Hex`, `verifyOcrToken`, `OcrTokenPayload` and the token TTL; verification binds exact image bytes, EX SCORE and MISS COUNT.

## Implementation and validation plan

- [x] Check clean starting state, BASE_SHA, isolated worktree and rename branch.
- [x] Confirm shared/env contracts and specify implementation boundaries.
- [x] Implement constants, token primitives, strict extraction validation and standalone handler.
- [x] Add mocked Fetch API unit tests covering formats, limits, arithmetic, provider failures, secrets and token tampering.
- [x] Run required lint/test/build/version checks using Node 22.23.4 and pnpm 10.0.0.
- [x] Check UTF-8 without BOM / LF for all three files and review exact diff scope.
- Local commit and clean-status read-back are reported in the completion message (avoids embedding the commit's own SHA in this artifact).

Validation: WebP/JPEG, notes absent/present/resolved, UUID, multipart fields, 2 MiB boundary, MIME/magic disagreement, optional good, required fields/enums/types, provider thought filtering, HTTP 429/503/500, timeout/network/JSON failures, no retries, header-only API key, no secret leakage; token HMAC, strict payload, expiry and exact expected values. Tests invoke the standalone handler with standard Request/FormData/Blob and mocked fetch; routed Worker smoke is deferred because router wiring is explicitly outside this PR.

## Commit split and rollback

One logical commit contains the three files: standalone OCR/token implementation, acceptance tests and this plan with validation evidence. Before committing, verify staged paths and encoding, and exclude generated/dependency changes. Rollback is a revert of that commit; no stored data or compatibility migration is involved.

## Validation evidence

| Command | Result |
| --- | --- |
| `volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api lint` | PASS |
| `volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api test` | PASS: 5 files, 186 tests, including 121 OCR/token cases |
| `volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api build` | PASS |
| `volta run --node 22.23.4 pnpm run sync:versions:check` | PASS: all versions synchronized |

Initial lint/test runs found an unsupported Vitest matcher and heterogeneous test-table inference. Replaced the matcher with supported call-count/argument assertions and explicitly typed that table; subsequent lint/test runs passed. Production implementation passed typechecking on the first run.

Review confirmed strict provider/schema validation, constant-time Web Crypto HMAC verification, exact payload binding, expiry at the expiration second, fail-closed errors, and no retry path. Image size is capped at 2 MiB; multipart overhead has a separate 64 KiB allowance, enforced against actual streamed bytes as well as Content-Length. No Gemini traffic was sent: all provider calls in tests are injected mocks.

All three changed files were checked by strict UTF-8 decoding, BOM/CR detection and final-newline checks. Staged path review and `git diff --cached --check` cover scope and whitespace; no PR-5-owned file, dependency, generated output or other layer is included.

Remaining integration validation: PR-5 router/CORS/middleware wiring and routed Worker smoke; PR-7 submission-time token verification; comparison with Phase 2 sample constants when that script becomes available; live Gemini behavior is untested by explicit task boundary. The existing env parser also requires EVIDENCE_BUCKET, consistent with ScoreAttackEnv, although this handler does not persist images.

Workflow reflection: the observed test-library compatibility issue was corrected locally; no repeated human correction or missing workflow decision rule warrants a skill update.
