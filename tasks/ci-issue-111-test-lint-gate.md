# Issue #111: CI and pre-deployment validation gates

Requirement source: [Issue #111](https://github.com/tts1374/iidx_score_attack_manager/issues/111).
This file is an execution plan included in the implementation branch and its later PR.
Delivery in this task stops at local validation and commit; push and PR creation require a later instruction.

BASE_SHA: de82f51697c6fee2869189afb947575b8e663415
Branch: `ci/issue-111-test-lint-gate`

## Objective

Run version consistency, lint, tests and build for PRs and main pushes, and block deployment side effects when pre-deployment validation fails.

## Non-goals

Repository settings, application code, package manifests, lockfile, song master workflow and new E2E infrastructure are outside this change.
Existing deployment triggers, permissions, concurrency, variables, secrets, destinations and wrangler commands remain intact.

## Changes and affected files

- Add `.github/workflows/ci.yml` with PR/main triggers, read-only contents permission and PR-only cancellation of superseded runs. Use Node 22.23.4 and pnpm 10.0.0 with the existing cache setup. Run frozen install, version check, recursive lint, tests and build without external secrets or variables.
- Add version check, recursive lint and tests immediately after frozen install in `.github/workflows/deploy-stg.yml` and `.github/workflows/deploy-prod.yml`. Keep the default success condition so failure prevents config preparation, remote migrations, API deployment, web-app build and Pages publication.
- Include this plan in `tasks/ci-issue-111-test-lint-gate.md`.

## Impact

Only GitHub Actions CI/deploy configuration and this execution plan change; no package source changes.
Deployment takes longer and fails before external side effects if existing validation fails.
Users, stored data, persistence compatibility, PWA behavior and startup behavior have no application-level changes.
Running main CI executions are not canceled by later pushes; existing deployment concurrency remains unchanged.

## Validation plan

- Confirm clean starting state, dedicated existing worktree, base SHA and branch rename before editing.
- Use `volta run --node 22.23.4 pnpm install --frozen-lockfile`, then run each of `pnpm run sync:versions:check`, `pnpm -r lint`, `pnpm -r test` and `pnpm -r build` through `volta run --node 22.23.4`.
- Parse all three workflow YAML files. Check CI triggers, runtime/cache, permissions, concurrency, exact command order and absence of external secrets/vars.
- Check deployment gate ordering before config preparation, migrations, API deployment, web-app build and Pages publication. Check there is no failure bypass and PROD Pages deployment still depends on successful build.
- Compare parsed deployment workflows against BASE_SHA after removing only the inserted gates to confirm existing configuration is preserved.
- Check all four changed files for strict UTF-8, no BOM and LF, then inspect `git diff --check`, diff and status for unrelated/generated changes.
- After later PR creation, confirm the new workflow starts on GitHub Actions and all jobs pass. This remote execution is outside the current local-only authorization.

## Rollback and optional repository setup

Revert the workflow change commit to restore the three workflow files immediately; no application/data migration rollback is needed.
After the first successful PR CI run, an owner may select the `Test, lint and build` job check from workflow `CI` in main branch protection/rulesets and require it before merging. Verify the actual reported check name first; do not change repository settings in this task.

## Commit plan

One logical commit: `ci: add PR validation and pre-deployment gates` containing the three workflows and this plan after local verification. All changes are manual; generated build outputs stay uncommitted.

## Progress

- [x] Design and contract confirmed
- [x] Impact identified
- [x] Implementation
- [x] Automated validation
- [x] Workflow and regression checks
- [x] Plan and completion evidence updated

## Local verification evidence

All commands below succeeded on 2026-12-13:

| Command | Result |
| --- | --- |
| `volta run --node 22.23.4 node --version` | v22.23.4 |
| `volta run --node 22.23.4 pnpm --version` | 10.0.0 |
| `volta run --node 22.23.4 pnpm install --frozen-lockfile` | All 6 workspace projects; already up to date; lockfile unchanged |
| `volta run --node 22.23.4 pnpm run sync:versions:check` | All versions synchronized |
| `volta run --node 22.23.4 pnpm -r lint` | All 5 packages passed |
| `volta run --node 22.23.4 pnpm -r test` | 38 test files, 435 tests passed; no failures |
| `volta run --node 22.23.4 pnpm -r build` | All 5 packages passed, including web-app postbuild |
| `python -c '<workflow and encoding assertions>'` | PyYAML 6.0.2 BaseLoader parsed 3/3 YAML files; all contract/order/baseline/encoding assertions passed |
| `git diff --check` | No whitespace errors |

Test breakdown: shared 4 files / 31 tests; pwa 1 / 1; db 5 / 40; public-catalog-api 2 / 25; web-app 26 / 338.
Non-failing output included the web-app MUI anchorEl warning and Vite chunk-size warning; neither required changes within this Issue.

The Python assertions checked exact CI trigger/permission/concurrency/runtime/cache/command values and absence of external secrets/vars.
For both deployment build jobs, install is step 4 and the three gates are steps 5-7.
STG config/migration/API deployment/web build/Pages push are steps 8/9/10/12/15; PROD config/migration/API deployment/web build/Pages artifact upload are steps 8/9/10/12/13.
Every deployment build step retains its default success condition without `if` or `continue-on-error`; the PROD Pages deploy job retains `needs: build` with no condition override.
Removing only the three inserted gate steps from each parsed deployment workflow produced an exact structural match with BASE_SHA, including triggers, permissions, concurrency, environment/secrets, destinations and commands.

The first byte-level check detected existing CRLF in the two deployment workflow working copies. Only the four changed files were normalized to LF, then all four passed strict UTF-8/no-BOM/LF assertions with no unrelated diff.
GitHub Actions execution remains unverified until the authorized later push/PR phase; local Windows results and static YAML checks do not replace that first Ubuntu runner execution.

Reflection: the encoding check caught and resolved the working-copy newline mismatch before commit. Existing instructions covered this case; no skill or scope expansion is needed.
