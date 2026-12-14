# Phase 4 PR-8 frontend foundation

Implementation artifact, included in this branch. Contract: dispatched Phase 4 PR-8 task; shared score-attack types and Phase 3 API handlers are authoritative.

BASE_SHA: 33cdf900dfd9247998cb688181ad5e495209987c
Branch: feat/sa-phase4-frontend-foundation

## Purpose and scope

Add WebP encoding with JPEG fallback, the typed Score Attack client, admin/results route foundations with immediate fragment-token removal, aligned ja/en/ko vocabulary, and Network-Only Score Attack API handling in the SW.

Affected packages: packages/web-app (utils, services, App route cases, dictionaries/tests, runtime public/sw.js), packages/pwa (SW/tests). No shared, DB or API changes. Existing five page layouts, Web Locks, persistence, app shell and isolation headers remain unchanged. New route displays are temporary placeholders, not PR-11 screens. Inspection found no SW bundling step: public/sw.js is the separately maintained, actually registered source, so the same minimal bypass must be applied there and both implementations tested.

User/data/compatibility impact: new optional online client and URL entries; admin tokens stay in sessionStorage and leave the URL immediately. No stored database or payload migration. PWA impact is limited to bypassing caches for /api/sa and descendants, including cross-origin requests. Existing startup/import paths require regression coverage.

## Execution and commits

Review follow-up (start HEAD: 207d90255137ae4055a5cffaaa14895766318f32): move the Score Attack bypass after the GET and HTTP(S) guards in both SW sources. Add explicit respondWith assertions proving API POST/PATCH/DELETE requests pass through untouched while API GETs remain Network-Only with isolation headers. Scope is the two SW sources, their shared test and this artifact. Validate all packages with lint/test/build plus version synchronization, then make one local fix commit; no push or PR. Rollback is a revert of that additional commit, with no persistence changes.

- [x] Verify clean baseline and rename initial branch.
- [x] Confirm directly related API/route contracts.
- [x] Commit 1: image/client foundations and unit tests, service wiring.
- [x] Commit 2: route/token helpers, App placeholders, translations and tests.
- [x] Commit 3: SW bypass with fetch-handler regression tests and final verification record.

## Validation

Cover WebP resize/no upscale, null/wrong MIME fallback and resource release; all client endpoints, multipart fields, 422/429 manual fallback, malformed/network/API errors and evidence URL security; BASE_URL routes and token removal including storage failures; SW same/cross-origin API bypass, normal cache, navigation, isolation and messages. Check dictionary key/placeholder parity and preserve all baseline keys/values.

Required final commands use `volta run --node 22.23.4 pnpm`: `run sync:versions:check`, `-r lint`, `-r test`, `-r build`. Check modified text UTF-8 without BOM/LF, diff scope and clean status after commits. Runtime route/SW smoke checks complement unit tests; record unavailable checks explicitly.

## Rollback

Revert these local commits together. No migration, dependencies or remote changes require recovery.

## Results and handoff

All implementation and automated validation completed locally on Node 22.23.4 / pnpm 10.0.0. No push, PR or remote Git operations performed. The final HEAD is provided in the completion report (a commit cannot include its own SHA).

### Changed files

- `packages/web-app/src/utils/image.ts`, `image.test.ts`: additive encoder; existing JPEG/QR functions preserved.
- `packages/web-app/src/services/score-attack-client.ts`, `score-attack-client.test.ts`, `app-services.ts`: nine endpoints, runtime response validation, safe image access, service wiring.
- `packages/web-app/src/utils/score-attack-route.ts`, `score-attack-route.test.ts`, `packages/web-app/src/App.tsx`, `App.song-master.test.tsx`: BASE_URL helpers, session credentials, initial/popstate/hash routes and placeholders.
- `packages/web-app/src/i18n/locales/{ja,en,ko}.json`, `packages/web-app/src/i18n/score-attack.test.ts`: 104 new keys per language, named placeholders and player vocabulary checks.
- `packages/pwa/sw/service-worker.ts`, `packages/pwa/test/service-worker.test.ts`, `packages/web-app/public/sw.js`: Network-Only API handling and shared regression coverage of both SW sources.
- This task artifact.

### Verification commands and outcomes

All pnpm commands below used the prefix `volta run --node 22.23.4`.

| Command | Outcome |
| --- | --- |
| `pnpm --version` | 10.0.0 |
| `pnpm run sync:versions:check` | Pass: versions synchronized |
| `pnpm -r lint` | Pass: pwa, shared, db, public-catalog-api, web-app |
| `pnpm -r test` | Pass after review correction: 988 tests / 50 files; package counts below |
| `pnpm -r build` | Pass: all five packages, Vite production build and web-app postbuild |
| `pnpm --filter @iidx/web-app exec vitest run src/utils/image.test.ts src/services/score-attack-client.test.ts` | Pass: 30 tests |
| `pnpm --filter @iidx/web-app exec vitest run src/utils/score-attack-route.test.ts src/App.song-master.test.tsx src/i18n/score-attack.test.ts` | Final pass: 36 tests |
| `pnpm --filter @iidx/web-app lint` | Final pass |
| `pnpm --filter @iidx/pwa test` | Final pass after review correction: 49 tests |
| `pnpm --filter @iidx/pwa lint` | Pass |
| `git diff --check` / staged diff checks | Pass |
| Scoped Python UTF-8/LF and baseline dictionary comparison | Pass; details below |

Full test package counts after review correction: shared **163** (5 files), db **68** (6), public-catalog-api **318** (7), pwa **49** (2), web-app **390** (30). Build warnings: existing large Vite bundle warning; tests also emit the existing MUI anchor warning and Node SQLite experimental notice. None fail validation.

During development, `pnpm --filter @iidx/web-app test -- src/utils/image.test.ts src/services/score-attack-client.test.ts` unexpectedly ran the whole suite because of argument forwarding: 363 passed / 5 failed. Fixed async rejection consistency and test Response reuse/assertions; subsequent focused and full suites pass. Strict TS checks initially identified test fixture unchecked indices; fixed. The first route run had 35 passed / 1 failed because its expected home URL ignored the configured BASE_URL; corrected to HOME_PATH, final 36 pass. Initial PWA run before adding dual-source coverage passed 23 tests; the first delivery passed 45, and the review correction now passes 49. These failures are resolved, not excluded.

### Contract and negative-path evidence

- Image tests cover landscape/portrait resize, exact edge, no upscale, null/wrong WebP MIME fallback, encoder/context/draw failures and bitmap close in finally. Browser canvas smoke: 2160x1080 PNG -> 1080x540 WebP (1644 bytes); simulated unsupported WebP MIME -> 100x50 JPEG (800 bytes). Older Safari hardware was not available; its MIME-fallback path was simulated and unit tested.
- Client tests cover all nine endpoints, multipart `image`/`payload`/optional fields, exact headers/URLs, no-store reads, complete ranking/submission nullability, malformed JSON/shape, API/network/unavailable errors, 422/429 manual results, IMAGE_EXPIRED/FORBIDDEN details, cross-origin/credential/path rejection, and redirect refusal. No live backend write was made.
- Routes cover root/subdirectory bases, encoded IDs, malformed/unrelated paths, initial admin/results, browser popstate/hash transitions, back navigation, remount, per-tournament credentials and blocked sessionStorage. Tokens are not logged. Both development and production browser smoke removed the fragment and stored credentials **before the first consent screen**. Production reload retained credentials, crossOriginIsolated=true and SW control; both placeholders displayed only existing back/title chrome and their localized status. Screenshots were captured and visually inspected; PR-11 screen implementation/approval remains outside this task.
- The same 24 SW tests run against TypeScript and the registered public JS: same/cross-origin API GET roots/results/images/admin/tournament paths never access Cache API and use no-store with isolation headers. API POST/PATCH/DELETE requests never call respondWith, fetch or Cache API; native browser fetch retains their untouched bodies. GET network errors do not fall back to shell, and normal assets/cache misses/navigation/import fallback/song-master/no-store/isolation/install/activate/version/skip-waiting still work.
- Production SW browser smoke deliberately seeded a stale API marker in the shell cache: fetch bypassed it and left it untouched; a fresh image request was not cached. Isolation headers, GET_SW_VERSION reply, registration.update(), reload and home return passed. An actual old-release-to-new-release upgrade and real offline browser session were not reproduced; lifecycle and offline paths are covered by handler tests.
- Production `dist/sw.js` was byte-identical to the runtime public source; `dist/404.html` matched `index.html`. There is no existing SW bundler: Vite copies the public source, while pwa TypeScript is compiled separately. No generated output was manually changed.
- Existing dictionary entries remain unchanged: ja 782 / en 784 / ko 782. New namespace is exactly 104 keys in each language; all named placeholders match, including all existing common keys. English already has the two plural variants `import.confirm.summary.update_existing_one` and `_other`; full-dictionary key differences are limited to these pre-existing keys, preserved per contract. No new player text contains prohibited implementation terms.
- Modified files are UTF-8 without BOM and LF; existing five page/component layouts, main startup entry, locks, shared/db/API and lockfile have no diff. Final clean status is checked after the local commit.

### PR-9 to PR-11 handoff

- Obtain `services.scoreAttackClient` (`ScoreAttackClient` / `FetchScoreAttackClient`); configuration and optional fetch injection reuse PublicCatalogRuntimeConfig / VITE_PUBLIC_CATALOG_API_BASE_URL. Use `isAvailable()` to gate online actions.
- `reencodeImageToWebp` returns bytes, dimensions, blob and actual mimeType; submit its blob so JPEG fallback remains supported. Defaults are 1080 / 0.82 / 0.85. The legacy JPEG helper is unchanged.
- requestOcr returns the shared union, including HTTP 422/429 fallbackToManual results. Branch on that union before reading extracted/checks; other failures use ScoreAttackClientError.kind/code/status/details. Reads use no-store. Admin images require a token and same API origin/path; redirects are refused.
- Helpers `buildScoreAttackAdminPath`, `buildScoreAttackResultsPath`, `matchScoreAttackAdminPath`, `matchScoreAttackResultsPath` use BASE_URL by default; match returns decoded tournamentId or null. `readScoreAttackAdminToken(id)` reads `iidx:sa:admin-token:<id>` from sessionStorage. Capture runs at module startup and on admin entries; never reconstruct a token fragment or persist it in localStorage. App RouteState names are `sa-admin` and `sa-results`, each with tournamentId. Replace only placeholders in PR-11.
- Namespace `score_attack` has `player`, `create`, `reading`, `submission`, `share`, `results`, `admin`, `storage`, `route`, `error`; ja is SSOT. Named parameters are count, total, needsReview and field. Preserve EX SCORE/MISS COUNT/SP/DP and use plain automatic-reading/online-results wording. Future screens must show retention, external sharing, replacement and review notices at their relevant decisions.
- Both SW sources currently need matching changes; dual-source tests protect this PR. A bundler consolidation is a separate task, not included here.

Retrospective: the runtime public SW copy was the only necessary scope expansion. Initial fixture/strict-typing/BASE_URL assertions were corrected before the final run. No additional workflow/skill changes are warranted within this implementation task.

### Neon review correction

Moved Score Attack GET handling below both the method and protocol guards in `packages/pwa/sw/service-worker.ts` and `packages/web-app/public/sw.js`, next to the song-master bypass. Non-GET requests retain the original native-fetch path; no SW response construction or body reading occurs. Both implementations are tested with real Request/FormData bodies for score reading and submission, plus JSON PATCH settings/review and DELETE requests. GET cases explicitly assert respondWith once, no-store fetch, isolation headers and zero Cache API reads/writes.

Regression evidence: after adding the corrected expectations but before moving the guards, `volta run --node 22.23.4 pnpm --filter @iidx/pwa test` failed exactly the ten non-GET cases (five paths in each implementation), with 39 passing. After the fix, all 49 PWA tests passed. Re-ran `volta run --node 22.23.4 pnpm -r lint`, `volta run --node 22.23.4 pnpm -r test`, `volta run --node 22.23.4 pnpm -r build` and `volta run --node 22.23.4 pnpm run sync:versions:check`: all passed, with 988 tests total. The production SW source-copy check and scoped UTF-8 without BOM/LF checks also passed. Earlier browser smoke results above describe the first delivery; no additional Safari/device or browser run was performed for this guard-only correction.

Review follow-up remains within four files, in one additional local commit; no push or PR creation. This review exposed an incorrect non-GET interception expectation in the initial tests, now replaced by assertions preserving the existing method boundary. No unrelated cleanup or workflow changes were added.
