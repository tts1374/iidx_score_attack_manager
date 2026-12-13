# Phase 2 PR-4 OCR verification CLI

This execution plan and usage note is bundled with the implementation commit.
The dispatched PR-4 task is the requirements contract; implementation is limited to
the standalone CLI, its Node test file, this note, and `.gitignore`.

BASE_SHA: de82f51697c6fee2869189afb947575b8e663415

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
volta run --node 22.23.4 node scripts/verify-ocr-samples.mjs --model gemini-2.5-flash --strict --out-json tmp/ocr-samples/flash.json --out-md tmp/ocr-samples/flash.md
```

The CLI makes one request per sample sequentially and never retries. Default
timeout is 8000ms. Responses with 429/503 or timeout are `rate_limited`; transport,
JSON and response-validation errors are `failed`. Both count as execution errors
and unsuccessful matches. Response time covers request plus response parsing,
excluding compression. p50 is the median and p95 uses nearest rank. All-case and
numeric-only EX/MISS results are reported separately; strict targets use all
cases. Formula verification alone does not prove correct extraction: a verified
sample with wrong EX or MISS increments `falseVerifiedCount` and always fails the
run. Strict mode also requires EX/MISS >=95% and mean response time <=3000ms.

Compression uses local ffmpeg, then Python/Pillow, then ImageMagick. It preserves
aspect ratio without upscaling; auto orientation uses the converter's metadata
handling. Use `--max-edge` / `--quality` for controlled comparisons. `--no-compress`
accepts prepared PNG/JPEG/WebP. The report records byte counts and warns above
2MiB; it does not silently exclude those samples.

Local validation (Node 22.23.4):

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
Live Gemini measurements were deliberately not run; extraction
accuracy, real latency and model availability remain unmeasured. Pillow and
ImageMagick fallback discovery is mocked; their actual conversion remains untested
on this machine. No package or dependency files were changed.
