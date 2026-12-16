# OCR model, retry, and v2 prompt update

## Contract and starting point

- Source: the dispatched OCR API task based on Phase 2 measurements and owner instructions.
- Worktree: `sa-p3-ocr-model-retry` (dedicated to this task).
- Branch: `fix/sa-ocr-model-retry-prompt` (renamed from the initial Orca branch).
- BASE_SHA: `cb2f3d4ee0cbc184e1e0d65260810b4e7ac1887b`; initial status was clean.
- Delivery is local implementation, validation, and commit only.

## Implementation plan

- Update `packages/public-catalog-api/src/env.ts` and all three environments in `wrangler.jsonc` to `gemini-3.5-flash-lite` and a 12000 ms per-attempt timeout.
- Synchronize the two prompt constants in `src/sa/ocr.ts` exactly with the supplied Phase 2 v2 text.
- Retry only an HTTP 503 response once after 500 ms, with an injectable wait and a fresh timeout signal for each attempt. Release the first response body before waiting.
- Preserve immediate handling of 429, other HTTP errors, timeout/abort, network errors, and invalid JSON; preserve tokens, numeric verification, schema, response shapes, sanitization, and no-store headers.
- Extend `test/sa-ocr.test.ts` and `test/env.test.ts` for configuration, prompt content, retry success/exhaustion, independent signals, and non-retry errors.
- No changes to other packages, scripts, dependencies, saved data, startup, or cache behavior. No real Gemini requests or remote operations.
- Use one logical implementation commit including this plan and verification evidence.

## Validation

- Run focused API OCR/configuration tests with mocked Gemini responses and injected waits.
- Under `volta run --node 22.23.4`, run `pnpm run sync:versions:check`, `pnpm -r lint`, `pnpm -r test`, and `pnpm -r build`.
- Review the diff and staged files, run `git diff --check`, and mechanically check every changed text file for strict UTF-8 without BOM and LF.
- Verify the final local commit and clean status. Record actual outcomes below.

## Rollback

Revert the single implementation commit to restore the prior model, 8000 ms timeout, prompts, and immediate 503 fallback. No schema migration or saved-data conversion is involved. Any later deployment or remote revert requires separate authorization.

## Results

- Implemented the model/timeout defaults in the parser and all Wrangler environments, exact v2 prompts, and one bounded 503 retry with a fresh signal per attempt.
- Focused OCR/configuration tests passed: 148 tests. Retry success verifies the issued token, response-body cancellation, 500 ms injected wait, identical request payloads, and two independent 12000 ms signals. Retry exhaustion stops at two requests; 429, 400, timeout/abort, network, and invalid JSON paths stop at one.
- Compared both prompt constants against the Phase 2 verification script: exact matches (LF-normalized source text).
- All required commands passed under Node 22.23.4: version synchronization, recursive lint, recursive tests (1009 tests in 52 files), and recursive build.
- Build reported a large frontend chunk warning; no build failures. Test output included Node's experimental SQLite warning.
- Diff review confirmed only the API implementation/configuration, API tests, and this task record changed. UTF-8 without BOM, LF, and diff whitespace checks passed for all six files.
- Validation initially exposed unsupported Vitest matcher usage and an exact-optional-property test setup error. Both test-only issues were corrected before the successful full checks.
- No real Gemini request, remote deployment, push, or PR creation was performed. No contract deviations remain; live model behavior is outside this task's validation scope.
