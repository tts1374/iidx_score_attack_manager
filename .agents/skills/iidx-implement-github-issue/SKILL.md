---
name: iidx-implement-github-issue
description: IIDX Score Attack Managerの確定済みIssueを番号・URL指定で実装・修正・検証するときに使う。Issue作成、開始指示文作成、既存PRのレビュー修正は別スキル。
---

# IIDX Implement GitHub Issue

指定 Issue の契約を許可範囲内で実装・検証・delivery へつなぐ。[AGENTS.md](../../../AGENTS.md)、[WORKFLOW.md](../../../WORKFLOW.md)、[QUALITY.md](../../../QUALITY.md) と対象の nested 規則を適用し、確認済みの同一内容は再読込しない。

## 契約と作業場所

1. Issue 本文・状態を取得し、Scope、Non-scope、Acceptance criteria、Required tests と今回の成果物を特定する。親/依存 Issue は契約・前提確認に必要な場合だけ読む。
2. branch・HEAD・既存変更を確認し、適切な目的別作業場所を選ぶ。既存変更を保護し、今回差分へ混ぜない。[作業分離](../../../WORKFLOW.md#work-isolation)に従い、該当時は worktree と BASE_SHA を記録する。
3. 直接関連する実装・テストから必要な根拠を探索し、[計画条件](../../../WORKFLOW.md#planning)に従う。計画はネイティブ Plan または Issue/PR に置ける。

契約の矛盾、closed/置換済み、受け入れ条件を変える未決定判断は事実を整理し、[人間判断の原則](../../../AGENTS.md#authority-and-human-gates)を適用する。判断依存の編集だけを保留し、契約内の局所方式選択を追加承認の理由にしない。

## 最小実装と互換性

- Issue 本文を上限とし、親 Issue やチェックリストを追加 backlog にしない。既存パターンを使い、新しいファイル・状態・依存を最小限にする。
- 変更が触れる[不変条件/高リスク境界](../../../AGENTS.md#product-invariants-and-high-risk-boundaries)だけを確認し、[互換性・境界検証](../../../QUALITY.md#behavior-and-boundaries)と[追加検証](../../../QUALITY.md#high-risk-checks)を適用する。
- 公開挙動、利用手順、データ契約が変わる場合は関連 docs を同期する。長期判断の記録も今回の確定契約に限り、ADR 作成を機械的に追加しない。

## 検証と受け入れ

- Issue の Required tests と QUALITY.md の該当基準を検証する。[CI 基準/ローカル省略条件](../../../QUALITY.md#baseline-checks)と[差分衛生](../../../QUALITY.md#diff-hygiene)を確認する。
- 各 Acceptance criterion を実装箇所/検証結果へ対応付け、失敗・未実施・未実装・仕様差異を区別する。既存の無関係な failure は今回へ混ぜない。

## 許可された GitHub delivery

[Delivery](../../../WORKFLOW.md#delivery) と現在のユーザー制限に従い、許可された段階だけを進める。

- 今回差分を stage し、staged diff と push 前の remote head を確認して commit/通常 push する。PR 作成前に AGENTS.md の作成アカウントと認証 actor を照合する。
- [PR テンプレート](../../../.github/pull_request_template.md)を使い、作成 PR を chat へ attach する。PR 本文・head と外部投稿結果を read-back する。
- [最新 head のレビュー/CI 確認](../../../WORKFLOW.md#review-and-ci)を行う。修正には[iidx-github-review-fix](../iidx-github-review-fix/SKILL.md)を使い、定期監視は依頼された場合だけ設定する。
- 結果を[完了報告と振り返り](../../../WORKFLOW.md#completion)に沿って示す。merge/close/cleanup 等へ許可を拡張しない。
