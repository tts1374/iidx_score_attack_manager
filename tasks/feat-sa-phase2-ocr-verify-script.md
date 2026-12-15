# Phase 2 PR-4 OCR verification CLI

This execution plan and usage note is bundled with the implementation commit.
The dispatched PR-4 task is the requirements contract; implementation is limited to
the standalone CLI, its Node test file, this note, and `.gitignore`.

BASE_SHA: de82f51697c6fee2869189afb947575b8e663415

## 120-image measurement follow-up

The owner's measurements found one false verification, repeated GREAT-row shifts,
BAD/POOR confusion, and false zeroes on F-COMBO. The owner also reported HTTP 404
for new use of the two Gemini 2.5 models and 8-second overruns in about 9–12% of
images. This follow-up changes local tooling only; API/product files remain out
of scope. No live Gemini requests, push or PR creation are authorized here.

Follow-up BASE_SHA: ea78ea9d176508059c247f8ede834daf2f5d95b0
Main synchronized: cb2f3d4ee0cbc184e1e0d65260810b4e7ac1887b

Execution plan: keep the six-rule prompt structure, response schema and number
verification contract; clarify the observed ambiguities, update model/timeout,
and add bounded 503-only retries plus optional inter-sample delay. Each HTTP
attempt has its own timeout. Retry backoff belongs to the measured per-sample
response time; inter-sample delay does not. Inject waits in mocked tests to avoid
slowing validation. Run all requested checks and commit the script/test/note as
one logical change after the authorized main-sync merge. Rollback is a revert of
the follow-up tooling commit. Dev-lead will remeasure all 120 images afterward.

## Plan

- Implement exported OCR constants, request/response validation, number verification,
  local image conversion, expected-data validation, metrics, and CLI reports.
- Keep API credentials in the request header only; never retain provider response
  bodies or exception text in diagnostics. Dry runs never load credentials or fetch.
- Test boundary and error paths with mocked fetch and temporary local images.
- Validate CLI help, template/dry-run, syntax, version synchronization, and encoding.
- Commit the four files as one logical change after validation, without push or PR.

The affected layer is local tooling only. Product users, stored data, shared types,
PWA, startup, and persistence compatibility are unaffected. No npm dependency is
added. Rollback is a revert of this tooling commit.

## Usage and results

Create a local sample set (ignored by Git):

```sh
volta run --node 22.23.4 node scripts/verify-ocr-samples.mjs --init-template
volta run --node 22.23.4 node scripts/verify-ocr-samples.mjs --dry-run
```

Place images in `tmp/ocr-samples`, replace the template's example values with
independently transcribed current-play results, and list every image in
`expected.json`. Either a top-level array or the following object is accepted:

```json
{
  "samples": [
    {
      "file": "ac-1p.png",
      "category": "ac_1p",
      "expected": {
        "exScore": 2000,
        "missCount": 0,
        "pgreat": 900,
        "great": 200,
        "good": 0,
        "bad": 0,
        "poor": 0,
        "detectedSide": "1P",
        "detectedEnv": "AC",
        "playOption": "正規"
      },
      "note": "Read the current/cyan player panel, not BEST or RIVAL"
    },
    {
      "file": "no-play.png",
      "category": "edge_noplay",
      "expected": { "exScore": null, "missCount": null }
    }
  ]
}
```

`exScore` and `missCount` are required, nonnegative integers or null; other
expected fields are optional. Null matches only an extracted null, never an API
failure or a missing field. Include `ac_1p`, `ac_2p`, `inf_ss_1p`, `inf_ss_2p`,
`inf_photo`, `edge_fc`, `edge_noplay`, and `edge_rival` cases, especially BEST /
RIVAL confusion, glare and cropped values. Give category and option expectations
when independently readable. Templates intentionally contain no credentials.

Once the owner has prepared samples and a real key in `GEMINI_API_KEY` (preferred)
or the local `packages/public-catalog-api/.dev.vars`, run measurements explicitly:

```sh
volta run --node 22.23.4 node scripts/verify-ocr-samples.mjs --strict --out-json tmp/ocr-samples/flash-lite.json --out-md tmp/ocr-samples/flash-lite.md
volta run --node 22.23.4 node scripts/verify-ocr-samples.mjs --model gemini-3.5-flash-lite --timeout-ms 12000 --retry-503 1 --delay-ms 6000 --strict --out-json tmp/ocr-samples/paced.json --out-md tmp/ocr-samples/paced.md
```

The default model is `gemini-3.5-flash-lite` and per-attempt timeout is 12000ms.
Samples run sequentially. Only HTTP 503 is retried: `--retry-503` defaults to 1,
accepts 0..5, and 0 restores no-retry behavior. Backoff is 500, 1000, 2000, 4000,
then 8000ms. Each attempt gets a fresh timeout signal; JSON records `attempts`.
429, other HTTP errors, timeouts and invalid responses are never retried.
`--delay-ms` defaults to 0 and accepts nonnegative integers up to 2147483647
(Node's timer limit); it waits after a sample finishes and before the next starts,
with no wait before the first or after the last. Choose spacing for the applicable
quota; retries also consume requests. Dry runs never wait or fetch.

Final 429/503 responses or timeout are `rate_limited`; transport,
JSON and response-validation errors are `failed`. Both count as execution errors
and unsuccessful matches. Response time covers all attempts, response parsing and
503 backoff, excluding compression and inter-sample delay. Thus retries can raise
the mean above the strict 3000ms target. p50 is the median and p95 uses nearest
rank. All-case and
numeric-only EX/MISS results are reported separately; strict targets use all
cases. Formula verification alone does not prove correct extraction: a verified
sample with wrong EX or MISS increments `falseVerifiedCount` and always fails the
run. Strict mode also requires EX/MISS >=95% and mean response time <=3000ms.

Compression uses local ffmpeg, then Python/Pillow, then ImageMagick. It preserves
aspect ratio without upscaling; auto orientation uses the converter's metadata
handling. Use `--max-edge` / `--quality` for controlled comparisons. `--no-compress`
accepts prepared PNG/JPEG/WebP. The report records byte counts and warns above
2MiB; it does not silently exclude those samples.

Initial implementation validation (Node 22.23.4, before the main-sync/follow-up):

- `node --test scripts/verify-ocr-samples.test.mjs`: 15 tests passed, no skips;
  API behavior uses mocked fetch only, including headers, no retries, malformed
  responses, false verification, dotenv and secret-free logs/reports/errors.
- `node scripts/verify-ocr-samples.mjs --help`: passed.
- Test-driven CLI `--init-template` -> generated PNG -> `--dry-run` -> JSON/Markdown:
  passed without a usable key; all temporary directories removed in `finally`.
- Real ffmpeg WebP smoke: 2160x1440 -> 1080x720; 40x20 unchanged; custom
  edge 30 reduced 60x120 -> 15x30. Portrait 1440x2160 dry-run also passed.
- `pnpm run sync:versions:check`: passed.
- `node --check` on both new scripts: passed.
- `pnpm -r test`: all 435 existing package tests passed (38 files); the new
  standalone Node tests do not enter Vitest's package test runs.
- `pnpm -r lint`: all five packages' TypeScript checks passed.
- Final four-file byte inspection: UTF-8 without BOM, LF; staged diff check passed.
  Removed the pre-existing BOM/CRLF from the modified `.gitignore` as required.

All commands above were invoked through `volta run --node 22.23.4`.
This worker deliberately made no live Gemini calls. Prompt changes still need
dev-lead's full 120-image remeasurement, especially the observed false verification
and the GREAT-row, BAD/POOR and F-COMBO cases; a matching formula alone is not
evidence of correct extraction. The owner's earlier observations motivated these
updates and are not validation of the new prompt. Pillow and
ImageMagick fallback discovery is mocked; their actual conversion remains untested
on this machine. The tooling follow-up changes no package or dependency files;
the separately authorized main-sync merge includes upstream package changes.

Follow-up validation (all under `volta run --node 22.23.4`):

- `node --test scripts/verify-ocr-samples.test.mjs`: 19 passed, no skips. Includes
  default 503 recovery, retry budgets 0/1/2/5, final failure, 429/4xx/timeout/JSON
  no-retry paths, fresh signals, cumulative latency, header-only credentials and
  body/error redaction. Injected waits verify pacing and avoid real backoffs.
- CLI help and temporary template -> PNG -> compressed dry-run/report smoke:
  passed in the Node tests; no real credentials or API calls were used.
- `node --check scripts/verify-ocr-samples.mjs scripts/verify-ocr-samples.test.mjs`
  and a separate `node --check scripts/verify-ocr-samples.test.mjs`: passed.
- `pnpm run sync:versions:check`: passed.
- `pnpm -r lint`: passed for all five packages.
- `pnpm -r test`: 1003 passed in 52 files; standalone script tests remain separate.
- `pnpm -r build`: passed, including web-app postbuild. Nonblocking SQLite
  experimental/MUI anchor warnings appeared in package tests, and Vite reported
  a large output chunk; no related product changes were made.
- Four authorized files checked as UTF-8 without BOM and LF. Main-sync retained
  `.dev.vars`, `.dev.vars.*`, the example exception, and `tmp/ocr-samples/` ignore
  rules. Final tooling diff is limited to script, tests and this note.

The owner/dev-lead still needs to run the full 120-image benchmark before review
approval and a separately authorized push/PR. No workflow Skill changes were
needed: the observed extraction errors are addressed in this OCR prompt change.
