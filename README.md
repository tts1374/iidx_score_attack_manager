# iidx_score_attack_manager (Web)

大会・エビデンス管理システムのWeb版実装です。

## 要件
- React + TypeScript
- SQLite WASM + OPFS 永続化
- PWA (Service Worker)
- Web Locks API による単一タブ排他

## ワークスペース
- `packages/web-app`
- `packages/shared`
- `packages/db`
- `packages/pwa`

## コマンド

Node.js 22.23.4を使用します。Volta経由で導入したpnpmには旧Node.jsが紐づいている場合があるため、実行するNode.jsを明示します。Voltaを使わない環境では、修正版Node.jsを選択したうえで通常の`pnpm`コマンドを実行してください。

```bash
volta run --node 22.23.4 pnpm install
volta run --node 22.23.4 pnpm dev
volta run --node 22.23.4 pnpm build
volta run --node 22.23.4 pnpm test
```

## 一覧フィルタ確認用サンプルデータ

ホーム一覧のフィルタ確認用に、デバッグモード限定でサンプル大会を自動生成できます。

1. 設定画面でアプリバージョンを 7 回タップしてデバッグモードを有効化
2. ブラウザ DevTools Console で以下を実行

```js
await window.__IIDX_DEBUG__?.seedHomeFilterSamples?.();
```

- サンプルのみ削除したい場合:

```js
await window.__IIDX_DEBUG__?.clearHomeFilterSamples?.();
```

- 生成データは `state(active/upcoming/ended)`、`category(pending/completed)`、
  `attr(imported/created/send-waiting)` を確認できる構成です。
- 詳細画面/提出画面の遷移保証のため、投入時は曲マスタから有効な `chart_id` を収集します。
  曲マスタ未取得状態では seed はエラーになります。

## i18n 運用ルール

運用原則は [AGENTS.md の i18n](AGENTS.md#i18n)、変更時の確認は [QUALITY.md](QUALITY.md#ui-and-i18n-checks) を参照してください。

## 曲マスタ配布のローカルモック
```bash
node scripts/mock-song-master-server.mjs --sqlite ./song_master.sqlite --schema 33 --port 8787
```

`packages/web-app/.env.example` を `packages/web-app/.env.local` にコピーし、`VITE_SONG_MASTER_SOURCE` を `web` または `mock` に設定してください。  
デフォルト想定は `web`（GitHub Releases latest）です。
開発時の `web` モードは Vite プロキシ経由で取得します。

詳細は `docs/web-app-spec.md` を参照してください。

## GitHub Pages デプロイ
- 公開先は Project Pages を想定: `https://<user>.github.io/iidx_score_attack_manager/`
- Vite の `base` は `packages/web-app/vite.config.ts` で `'/iidx_score_attack_manager/'` に設定済み
- デプロイ運用:
  - `build-song-master.yml`: 毎日 `19:00 UTC`（`04:00 JST`）に起動。最新タグのコードを checkout して曲マスタ資産のみ更新し、PROD に反映
  - `deploy-stg.yml`: `main` への push（マージ）時に STG へ反映
  - `deploy-prod.yml`: tag push 時に PROD へ反映
  - `VITE_BASE_PATH` で配布先の base path を切り替え（prod: `/iidx_score_attack_manager/`, stg: `/iidx_score_attack_manager-stg/`）
- GitHub 側設定:
  - `Settings -> Pages -> Source` を `GitHub Actions` に設定

## SPA 直リンク対策
- 方式 A（404 フォールバック）を採用しています。`BrowserRouter` 相当の URL を維持したいためです。
- `packages/web-app/package.json` の `postbuild` で `dist/index.html` を `dist/404.html` にコピーします。
- これにより `/<repo>/some/path` への直リンクでも `index.html` が返り、クライアント側ルーティングで画面表示できます。
