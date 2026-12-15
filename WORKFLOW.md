# WORKFLOW.md

[AGENTS.md](AGENTS.md) は常時制約・権限・製品不変条件、[QUALITY.md](QUALITY.md) は検証基準の正本とする。フェーズ別手順は[リポジトリ Skill](AGENTS.md#task-skills)を使う。

## Planning

- 既存責務内の局所〜中規模変更は、対象・予定ファイル・検証方法を短く示して実装する。探索は必要な根拠が得られる範囲で自律的に行う。
- [高リスク領域](AGENTS.md#product-invariants-and-high-risk-boundaries)、アーキテクチャ変更、セキュリティ・再現性・整合性へ影響する変更では実装前に計画を書く。途中でこれらへの波及が分かったら再判定する。
- 計画・証跡はネイティブ Plan または Issue/PR に置く。目的・非目的、対象層/ファイル、ユーザー/データ/互換性への影響、検証、ロールバック、論理コミット単位を必要に応じて記載する。要求の正本は Issue とし、本文を複製せず参照する。
- 別の計画ファイルは具体的な設計・引き継ぎ用途がある場合の任意成果物とする。既存の `tasks/*.md` は履歴として保持し、別計画のために書き換えない。
- スコープ・権限の拡張が必要なら理由を示し、新しい人間判断に依存する操作だけを[権限規則](AGENTS.md#authority-and-human-gates)に従って保留する。

## Work isolation

- 1 worktree = 1 branch = 1 purpose、1 PR = 1 purpose とする。
- 高リスク実装・高リスク PR 作業は専用 git worktree を必須とする。軽量なレビュー・文面作成・調査・低リスク局所作業では不要。
- PR 作業・高リスク作業では開始時に worktree と `BASE_SHA: <sha>` を記録する。レビュー・競合解消に必要な場合を除き、途中の rebase/merge を避ける。
- commit 前に status と staged diff を確認し、今回の論理単位だけを stage する。既存変更を保護し、明示的な意図がなければ機械生成差分と手動ロジックを分離する。生成物の直接編集や意図しない lockfile 変更を含めない。

## Delivery

番号・URLで指定された確定済み Issue の実行依頼は、制限がなければ実装・検証・commit・通常 push・PR 作成・対象 PR への結果報告・契約内のレビュー修正/再レビュー・最新 head のレビュー/CI 完了確認までを含む。

- ローカルのみ・計画のみ・追跡のみ等の現在の制限を各操作に適用する。commit の許可だけで push/PR へ進まない。単独の局所修正や Skill/運用文書更新へ、この Issue 実行既定範囲を拡張しない。
- 対応フェーズの[実装 Skill](.agents/skills/iidx-implement-github-issue/SKILL.md)・[レビュー修正 Skill](.agents/skills/iidx-github-review-fix/SKILL.md)を使う。
- [PR テンプレート](.github/pull_request_template.md)で具体的な問題と結果、実装差分、影響、検証と未達を記載する。高リスク変更では互換性/保存/PWA/起動への影響、ロールバック、関連 docs 更新も記載する。
- Issue は `Refs #<number>` で参照し、close 許可がある場合だけ自動 close キーワードを使う。actor と read-back は AGENTS.md に従う。
- 通常 PR を既定とし、実装・差分・説明がレビュー不能な途中段階だけ Draft を使う。レビュー可能になれば許可範囲で解除する。画面の人間承認、レビュー/CI 待ち、取得不能な確認は PR 本文のマージ条件に記録する。
- 実行中のレビュー/CI 確認と定期監視を区別する。定期監視は依頼時だけ設定し、同一 PR の既存監視を再利用して追跡のみ/修正可能の権限を記録する。

## Review and CI

- PR head SHA、レビュー対象 commit/完了状態、全 thread 状態、必須チェック、merge 阻害を取得する。Codex レビューと該当 CI を品質根拠とし、旧 head、リアクション、指摘がないことだけを承認根拠にしない。
- 必須チェックは適用される Branch Protection/ruleset から取得する。取得不能なら別経路を試して不確実性を報告し、成功/対象なしと推測したり、新しい必須チェック・停止条件を追加したりしない。
- CI の既定基準は [QUALITY.md](QUALITY.md#baseline-checks) に置く。CI は検証、Branch Protection/ruleset は設定されたリモートの merge/push 制限を担う。いずれも人間ゲートの操作許可を与えず、文章規則は物理ガードの代わりにならない。
- 最新 head のレビュー依頼がなければ許可範囲で依頼し、重複を避ける。head 更新後は旧結果を引き継がず、レビュー・有効な未対応指摘・CI を再確認する。
- マージ可能と通知する直前にも現 head を確認し、レビュー完了・有効な未対応指摘なし・必須 CI 成功・merge 阻害なしが揃っていることを確かめる。待機・取得不能・失敗・未検証を区別する。
- Issue 必須検証は取得手段が失敗しても別手段で続行する。代替検証が受け入れ条件を変える場合は根拠と選択肢を人間判断へ渡す。通常 PR 化は検証達成やマージ承認を意味しない。
- 依頼された定期監視は状態不変の通知を避け、マージ可能または人間対応が必要になった時点で 1 回通知して終了する。PR close/merge でも終了し、未設定を監視中と報告しない。

## Authorized close and cleanup

[AGENTS.md](AGENTS.md#authority-and-human-gates) の明示許可がある場合だけ、merge → merged state の read-back → close evidence 確認 → Issue close → branch/worktree cleanup の順に進める。各外部操作を read-back してから後段へ進む。レビュー修正の権限に thread resolve/dismiss は含めない。

## Completion

- 受け入れ条件を差分/証跡へ対応付け、[QUALITY.md](QUALITY.md#completion) を満たす。変更ファイル、検証結果/省略理由、契約との差分、残リスク、commit/push/PR/レビューの状態を報告する。
- 結果報告とレビュー完了時に、観測したミス・ユーザー訂正・確認済み指摘・手戻りを短く振り返る。繰り返す判断の問題だけを Skill 更新候補とし、編集は許可範囲内に限る。振り返りだけのために成果物・空 commit・外部投稿を作らない。
