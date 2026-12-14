# Phase 4 PR-8 frontend foundation

Implementation artifact, included in this branch. Contract: dispatched Phase 4 PR-8 task; shared score-attack types and Phase 3 API handlers are authoritative.

BASE_SHA: 33cdf900dfd9247998cb688181ad5e495209987c
Branch: feat/sa-phase4-frontend-foundation

## Purpose and scope

Add WebP encoding with JPEG fallback, the typed Score Attack client, admin/results route foundations with immediate fragment-token removal, aligned ja/en/ko vocabulary, and Network-Only Score Attack API handling in the SW.

Affected packages: packages/web-app (utils, services, App route cases, dictionaries/tests, runtime public/sw.js), packages/pwa (SW/tests). No shared, DB or API changes. Existing five page layouts, Web Locks, persistence, app shell and isolation headers remain unchanged. New route displays are temporary placeholders, not PR-11 screens. Inspection found no SW bundling step: public/sw.js is the separately maintained, actually registered source, so the same minimal bypass must be applied there and both implementations tested.

User/data/compatibility impact: new optional online client and URL entries; admin tokens stay in sessionStorage and leave the URL immediately. No stored database or payload migration. PWA impact is limited to bypassing caches for /api/sa and descendants, including cross-origin requests. Existing startup/import paths require regression coverage.

## Execution and commits

- [x] Verify clean baseline and rename initial branch.
- [x] Confirm directly related API/route contracts.
- [x] Commit 1: image/client foundations and unit tests, service wiring.
- [x] Commit 2: route/token helpers, App placeholders, translations and tests.
- [ ] Commit 3: SW bypass with fetch-handler regression tests and final verification record.

## Validation

Cover WebP resize/no upscale, null/wrong MIME fallback and resource release; all client endpoints, multipart fields, 422/429 manual fallback, malformed/network/API errors and evidence URL security; BASE_URL routes and token removal including storage failures; SW same/cross-origin API bypass, normal cache, navigation, isolation and messages. Check dictionary key/placeholder parity and preserve all baseline keys/values.

Required final commands use `volta run --node 22.23.4 pnpm`: `run sync:versions:check`, `-r lint`, `-r test`, `-r build`. Check modified text UTF-8 without BOM/LF, diff scope and clean status after commits. Runtime route/SW smoke checks complement unit tests; record unavailable checks explicitly.

## Rollback

Revert these local commits together. No migration, dependencies or remote changes require recovery.

## Results and handoff

Pending implementation and validation.
