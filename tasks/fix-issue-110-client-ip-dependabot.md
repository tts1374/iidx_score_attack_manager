# Issue #110 execution plan

- Contract: [Issue #110](https://github.com/tts1374/iidx_score_attack_manager/issues/110).
- Mode: Plan Mode (security and dependency monitoring configuration).
- BASE_SHA: `bb6fc76c92e83ebe72041547dfde166a4c2cc1cf` (rebased from the original `de82f51697c6fee2869189afb947575b8e663415` after PR #112 merged).
- Branch: `fix/issue-110-client-ip-dependabot`.
- Artifact: included with the implementation commit; the follow-up instruction authorizes push, a normal PR, and CI verification, without merge or direct Issue close.

## Purpose

Prevent spoofed `X-Forwarded-For` values from spreading rate-limit fingerprints when Cloudflare's client IP header is absent, and enable scheduled dependency update monitoring.

## Non-goals

No dependency upgrades, package manifests or lockfile changes, rate-limit algorithm redesign, Web app changes, or deployment. Do not modify PR-2's `.gitignore`, `.dev.vars.example`, migrations, `env.ts`, `env.test.ts`, or `wrangler.jsonc`.

## Changes and affected files

1. `packages/public-catalog-api/src/rate-limit.ts`: remove the forwarded-IP helper and fallback; use only trimmed, nonempty `CF-Connecting-IP`, otherwise `unknown`.
2. `packages/public-catalog-api/test/rate-limit.test.ts`: add isolated unit and spoofing regression tests without editing `test/index.test.ts`.
3. `.github/dependabot.yml`: version 2; weekly npm updates at `/` with a five-PR limit and grouped minor/patch updates; weekly GitHub Actions updates at `/` with a three-PR limit.
4. This plan: record execution and validation evidence.

## Impact and compatibility

- Layers: public-catalog API request fingerprint selection and GitHub dependency monitoring only.
- Production/STG assumes direct Cloudflare Workers ingress supplies platform-controlled `CF-Connecting-IP`. Existing nonempty CF-based fingerprints remain unchanged for the same salt.
- Local development and other environments without that header share the `unknown` rate-limit bucket. Client-controlled forwarded headers cannot select another bucket.
- No DB schema, stored payload, migration, PWA, startup, persistence, or Web Locks changes. Existing audit records are retained; fallback fingerprint selection changes only for subsequent requests.
- Dependabot configuration enables future update PRs; no package versions change in this task.

## Validation plan

- Normal: IPv4/IPv6, surrounding whitespace, stable fingerprints for the same IP/salt, CF precedence when both headers exist.
- Negative/boundary: missing, empty, and whitespace-only CF values, with and without XFF; varied single/list XFF values all resolve to `unknown` and the same fingerprint.
- Run via `volta run --node 22.23.4` (pnpm 10.0.0):
  - `pnpm --filter @iidx/public-catalog-api lint`
  - `pnpm --filter @iidx/public-catalog-api test` (including existing `index.test.ts`)
  - `pnpm --filter @iidx/public-catalog-api build`
  - `pnpm run sync:versions:check`
- Parse YAML and verify required fields/options against GitHub's [Dependabot reference](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference).
- Verify changed files are UTF-8 without BOM and LF, `git diff --check` passes, and forbidden PR-2 paths/manifests/lockfile have zero diff against BASE_SHA.
- QUALITY.md section 9: check API boundary regressions, document ingress assumptions and rollback, and keep unrelated layers untouched. No live deployment is authorized.

## Rollback

Revert this task's implementation commit, then repeat package lint/test/build and version checks. No data migration or restoration is required. Reverting the IP change restores the original XFF bypass risk, so any later release rollback must account for that exposure. Reverting the Dependabot configuration stops scheduled version-update configuration; already opened PRs are unaffected.

## Commit plan

One logical commit containing this plan, the IP trust fix, regression tests, and dependency monitoring configuration for Issue #110, after all required checks. Review the staged diff before commit; the follow-up instruction authorizes normal push and PR creation after rebasing and repeating required checks.

## Progress

- [x] Contract and isolated worktree confirmed; initial status clean and HEAD matched the original base; rebased without conflicts onto the BASE_SHA above.
- [x] Impact and rollback identified.
- [x] Implementation and security regression tests.
- [x] Required automated checks and scope verification.
- Final encoding/staged-diff verification precedes the local commit; commit SHA is reported separately.

## Validation results

- Runtime: `volta run --node 22.23.4 node --version` returned `v22.23.4`; `volta run --node 22.23.4 pnpm --version` returned `10.0.0`.
- Before the source fix, `volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api test -- test/rate-limit.test.ts` ran all three test files (the script forwarded the extra `--`); 9 spoofed-XFF regression cases failed and 35 tests passed. This confirmed the new tests detect the original defect.
- After the fix:
  - `volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api lint`: passed.
  - `volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api test`: passed, 3 files / 44 tests (19 new rate-limit tests, 24 existing index tests, 1 existing deletion utility test).
  - `volta run --node 22.23.4 pnpm --filter @iidx/public-catalog-api build`: passed.
  - `volta run --node 22.23.4 pnpm run sync:versions:check`: passed; all versions synchronized.
- After rebasing onto PR #112's main commit, all four commands above passed again with the same 44 tests; the implementation was unchanged.
- YAML validation: Python `yaml.safe_load`, then `jsonschema` validation against `https://www.schemastore.org/dependabot-2.0.json`, passed. This is SchemaStore's schema, supplemented by the official GitHub option reference, not a GitHub service-side run.
- Required-field assertions passed: `version: 2`, exactly npm and GitHub Actions entries, root directory, weekly schedules, limits 5/3, and npm minor/patch grouping matching all dependency names.
- `git diff --check` passed; comparison against BASE_SHA found no differences in forbidden PR-2 files, root manifest or lockfile. Final staged scope verification also checks every `package.json` and existing `index.test.ts`.
- Residual validation gap: no deployed production/STG request or actual Dependabot run was exercised; deployment is outside authorization. Platform-controlled CF ingress remains the production/STG trust assumption. Missing headers intentionally share the `unknown` bucket.
- Retrospective: the package test script forwarded `--` instead of narrowing the first run; the full-suite output was inspected and provides the regression evidence. No implementation rework or skill changes were needed.
