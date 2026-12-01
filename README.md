# fliq

開いた瞬間に書けるメモ & フリックで進めるタスク管理。モバイルファーストの Web アプリ。

<p>
  <img src="docs/skeleton.png" width="240" alt="skeleton" />
  <img src="docs/home.png" width="240" alt="home" />
  <img src="docs/flick.png" width="240" alt="flick" />
</p>

## 操作

| 操作 | 未着手 | 進行中 | 完了 |
| --- | --- | --- | --- |
| 右フリック | → 進行中 | → 完了 | 削除 |
| 左フリック | 削除 | → 未着手 | → 進行中 |

- メモ欄で `Enter` で追加（`Shift+Enter` で改行）。✦ ボタンで Workers AI がメモをタスクに分解。
- カードをタップで編集。移動・削除はトーストから「元に戻す」。
- キーボードではカードにフォーカスして `←` / `→` がフリックと同じ動作。

## 技術選定と理由

| 領域 | 採用 | 理由 |
| --- | --- | --- |
| 実行基盤 | **Cloudflare Workers + Static Assets** | API と SPA 配信を 1 つの Worker にまとめられ、全世界のエッジから配信されるので初回表示が速い。Pages ではなく Workers を選んだのは、Cloudflare が今後の推奨を Workers Static Assets に寄せているのと、`run_worker_first` で `/api/*` だけを Worker に通し静的ファイルは Worker を起動せず返せる（無料枠も節約）ため。 |
| DB | **Cloudflare D1** | Workers から同一ネットワークで叩ける SQLite。タスクのような小さな構造化データに十分で、マイグレーションも `wrangler d1 migrations` で管理できる。KV は結果整合で「別端末で即反映」に弱く、Durable Objects はこの規模には過剰。 |
| AI | **Workers AI** (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) | 指定どおり。日本語を扱え、JSON Schema 指定の構造化出力に対応したモデルの中で応答が速い fp8-fast 版を採用。モデル名は `AI_MODEL` 変数で差し替え可能。 |
| API | **Hono** | Workers 向けに設計された超軽量ルーター（依存なし・数 KB）。Cookie ヘルパーや型付き Bindings があり、Express 風に書ける。 |
| 認証 | **Google Sign-In（OpenID Connect, 自前実装）** | 要件が Google のみなので、Auth.js 等の汎用ライブラリを入れず約 150 行で実装。`response_type=id_token` + `form_post` で受け取った ID トークン（JWT）を、Google の公開鍵（JWKS）で Worker 内で署名検証し、`iss`/`aud`/`exp`/`nonce`/`state` も確認する。**クライアントシークレットが不要**なので、漏えいリスクのある秘密情報をどこにも保存しない。セッショントークンは HttpOnly Cookie、DB には SHA-256 ハッシュのみ保存（DB 流出時もトークンを使えない）。 |
| フロント | **React 19 + Vite** | `@cloudflare/vite-plugin` で Vite 開発サーバー内に本物の Workers ランタイム（workerd）が立ち、フロントと API を 1 コマンドで同時開発できる。 |
| アニメーション | **Motion (旧 Framer Motion)** | フリックに必要な「ドラッグ＋速度判定＋スプリング」、リストの追加/削除のレイアウトアニメーション（`layout` / `AnimatePresence`）、タブのインジケーター移動（`layoutId`）を宣言的に書ける。`reducedMotion="user"` で OS の視差効果を減らす設定も尊重。 |
| スタイル | **素の CSS（CSS 変数）** | Liquid Glass は `backdrop-filter`・多層 `box-shadow`・疑似要素のハイライト/縁の屈折表現の組み合わせで、ユーティリティ CSS よりも直接書く方が読みやすく軽い。 |
| E2E テスト | **Playwright**（ローカルの Chrome を使用） | 実ブラウザでマウスを押してドラッグする本物のフリック操作を再現できる。同じテストを `BASE_URL` 指定で本番にも流せる。 |

### 「開いた瞬間メモ」のための工夫

1. `index.html` にスケルトンと `autofocus` 付きの `<textarea>` を **インラインの HTML/CSS** で埋め込み。JS のダウンロード前の最初の描画で入力できる。
2. React 起動時に、その時点までに打った文字・カーソル位置・フォーカスを React 側の入力欄へ引き継ぐ。
3. データは **ローカルファースト**（localStorage）で即表示・即保存し、ログイン中はバックグラウンドで D1 と同期（最終更新優先）。オフラインでも使え、ログイン前に書いたメモはログイン時にアカウントへ取り込まれる。
4. Web フォントを読み込まず、システムフォントで描画をブロックしない。

## セットアップ

```bash
npm install
cp .dev.vars.example .dev.vars        # DEV_LOGIN=1 はローカル E2E 用
npx wrangler d1 migrations apply fliq-db --local
npm run dev                            # http://localhost:5173
npm test                               # Playwright E2E（ローカル）
```

Workers AI をローカルでも本物で使う場合は `wrangler login` 後に `CF_REMOTE=1 npm run dev`（`.dev.vars` の `AI_STUB` を消す）。

### デプロイ

```bash
npx wrangler login
npx wrangler d1 create fliq-db          # 出力された database_id を wrangler.jsonc に設定
npx wrangler d1 migrations apply fliq-db --remote
npx wrangler secret put GOOGLE_CLIENT_ID   # クライアントシークレットは不要
npm run deploy
BASE_URL=https://<your-worker>.workers.dev npx playwright test   # 本番 E2E
```

Google Cloud Console で OAuth クライアント（ウェブアプリケーション）を作成し、承認済みリダイレクト URI に `https://<your-worker>.workers.dev/api/auth/callback` を登録してください。自分だけで使う場合はアプリを「テスト」のままにして、自分のアカウントをテストユーザーに追加すれば十分です。

## 構成

```
index.html            インラインのスケルトン + 即入力できるメモ欄
src/client/           React アプリ（store.ts: ローカルファースト + 同期）
src/worker/           Hono API（auth.ts / ai.ts / index.ts）
migrations/           D1 スキーマ
tests/                Playwright E2E
```
