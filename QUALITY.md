# QUALITY.md

検証基準の正本。スコープ・不変条件は [AGENTS.md](AGENTS.md)、計画・delivery は [WORKFLOW.md](WORKFLOW.md) に従う。変更挙動と失敗影響に比例した検証を行い、未変更層へ機械的に広げない。

## Baseline checks

リポジトリ CI の既定基準:

```sh
pnpm run sync:versions:check
pnpm -r lint
pnpm -r test
pnpm -r build
```

Node/pnpm はリポジトリ指定版を使う（[README のコマンド](README.md#コマンド)参照）。ローカルではコード・設定・スキーマ・契約・依存変更に関連する lint/test と build または型検査を、影響する参照側も含めて行う。docs-only は理由を明記して製品 lint/test/build を省略できるが、リンク/参照・差分衛生・バージョン同期を確認する。ローカルの省略はリモート必須 CI の免除ではなく、[WORKFLOW.md](WORKFLOW.md#review-and-ci) で別途確認する。

## Behavior and boundaries

- 検証範囲を変更した契約面に対応させ、未検証の gap と risk を報告する。関連テストがない場合も再現可能な局所/手動確認を行う。
- ロジック・バリデーション・API・payload・contract・request handling 変更では、正常系 1 件以上と境界/異常系 1 件以上を確認する。該当する duplicate、empty、nullability、content-type、size limit、optional field、error path を含める。
- runnable entrypoint の新設/変更では unit test に加え runtime smoke check を行う（Worker/server/CLI 起動、startup/import route、runtime wiring/設定）。
- 保存値の受理条件を狭める場合は、生成時変換・実保存値・読込条件を対応付け、保存 → 再読込の往復を契約と照合する。新規入力条件と過去保存値の互換性を区別する。

## UI and i18n checks

UI/文言/i18n/メッセージ変更では、対象画面/機能を [UI 原則](AGENTS.md#ui-text-and-information)と [i18n 規則](AGENTS.md#i18n)に照らして確認する。

- 意図した文言、レイアウト、操作、ja/en/ko の意味、変数、glossary、accessible label を確認する。
- 影響する light/dark、loading/empty/error/disabled、折返し/省略表示、状態差分を確認する。
- 画面改善 Issue は比較証跡を提示し、AGENTS.md が定める人間承認を得る。隔離プレビューと実起動/DB/OPFS 検証を区別する。

## High-risk checks

[高リスク領域](AGENTS.md#product-invariants-and-high-risk-boundaries)の変更に対応する行を適用し、層をまたぐ影響と失敗経路も確認する。

| 変更境界 | 必要な検証根拠 |
| --- | --- |
| Web Locks / 単一タブ | 二重起動の排他、既存タブ誘導/競合、無限待機/再試行や誤検知がないこと、import/share 起点。multi-tab 設計変更では回帰/耐障害性の根拠と品質基準更新。 |
| PWA / Service Worker / COOP-COEP / 起動 | 初回起動、更新/再読込、crossOriginIsolated、通常/import/share 導線、キャッシュ不整合がないこと。 |
| SQLite WASM / OPFS / schema / user_version / migration / evidence / import-export | 既存データ維持、migration/形式の互換性、保存/再起動後の整合性、失敗時の処理。 |
| share/save/launch / payload/shared 型 / def_hash | 同一入力の期待出力、既存契約との整合、URL/共有経路、関連層の追随。 |
| song master 検証/更新 | 更新検知、不正データの失敗、既存参照/旧データ互換性、network-only no-store。 |
| 公開カタログ API/client/Service Worker | エラーを含む応答・リクエスト・キャッシュ戦略の no-store 一貫性、該当 API の境界/異常系。 |
| 複数 package / CI/CD/release/deploy / 依存 / セキュリティ | 参照側/runtime/設定の整合、再現性/データ整合、ロールバック可能性、影響と関連 docs 更新の記録。 |

## Diff hygiene

- `git diff --check` と diff/status で目的外・生成物・lockfile・rename/reorder・整形だけの変更を確認する。
- 変更テキストの UTF-8 no BOM / LF を機械確認し、文字化けや異常な全文差分を確認する。Markdown/Skill 変更では相対リンクとセクション参照も確認する。
- 外部状態変更は [read-back 規則](AGENTS.md#authority-and-human-gates)を適用する。未実施の build/test/manual check/read-back を成功と記載しない。

## Completion

要求された変更と該当する必須検証を満たすこと。失敗・待機/取得不能・未検証、未実施理由、契約との差分、残リスクを報告する。status は clean または未 commit 差分を説明可能にし、未確認の作業を完了扱いにしない。
