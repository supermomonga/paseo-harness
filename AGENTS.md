# Repository Guidelines

## Design and Configuration Guidelines

- 設計の判断は `docs/adr` に、用語は `CONTEXT.md` に記録されている。変更の前に関係する ADR を読む。
- Provider Plugin（`packages/provider`）は Bundle（`packages/bundle`）のビルド結果を `server/generated/bundle-files.ts` に埋め込んで配布する（ADR 12）。Bundle を変えたら `bun run build` を実行し、生成されたファイルもコミットする。CI は生成し直した結果とコミットされたファイルが一致しないと失敗する。
- Bundle と Provider Plugin の間のメッセージは `packages/provider/server/protocol.ts` で定義する。Bundle はこれを相対パスで読み込み、ビルド時に取り込む。
- Managed Runtime の dsh は `packages/provider/runtime/dsh` の `package.json` と `package-lock.json` から `npm ci` でインストールする（ADR 29）。この 2 つは `server/generated/dsh-runtime-files.ts` に埋め込まれる。dsh のバージョンを変えるときは `server/runtime/pins.ts` の `MANAGED_DSH_VERSION` を変えてから `bun run lock:dsh` を実行し、ロックファイルの差分を確認する。ロックファイルを手で編集しない。新しくインストールスクリプトを持つ依存が加わると `lock:dsh` は失敗する。その依存のスクリプトを読み、`scripts/embed-dsh-lock.ts` の `INSTALL_SCRIPTS` に実行する（`true`）か、しない（`false`）かを書いて、もう一度実行する（ADR 31）。
- Managed Runtime の pnpm と `skills` は `packages/provider/runtime/tools` のロックファイルから入れる（ADR 66）。版を変えるときは `server/runtime/pins.ts` の `MANAGED_TOOLS` と `packages/bundle/package.json` の開発用の依存を同じ版に変え、`bun install` と `bun run lock:tools` を実行する。版の変更で OVERVIEW と README の記述も直す。
- `packages/provider/OVERVIEW.md` はプラグインレジストリの一覧ページに載る。変えたら `OVERVIEW.zh-CN.md` も同じ内容に直す。説明文は `packages/provider/package.json` の `description`、`paseo-plugin.json` の `description` と `translations` でそろえる。
- OVERVIEW には `paseo plugin add`、`npm install`、`npm i` を書かない（レジストリの検証で弾かれる）。インストールの手順は README に書く。実行時にダウンロードするもの、送信するデータの行き先、依存関係のインストールスクリプトを変えたら、OVERVIEW の記述も直す。
- ルートの `README.md` は利用者向けに書き、開発者向けの内容（パッケージの構成、仕組みと ADR、開発のコマンド、リリースの手順）は `CONTRIBUTING.md` に書く。
- `packages/provider/assets/listing/` の画像は一覧ページと README で使う。UI の見た目を変えたら撮り直す。撮るときはサンプルのデータを使い、API キー、ホスト名、ワークスペース名、ホームディレクトリのパス、使用量などの個人の情報を写さない。
- 一覧ページの画像は 1920×1200 の WebP で、暗い背景に見出しと説明文を置き、UI の一部を 3 倍の解像度で撮って拡大したものを角の丸いカードに入れる（paseo-heartbeats と同じ形）。色はアイコン（`assets/icon.png`、バイオレット）に合わせる。アイコンの記号はプロバイダのアイコン `icon.svg` と同じものにする。

## Releasing

- `release.yml` は `packages/provider/package.json` の version が変わったときだけ npm に publish する。version を勝手に変えない。リリースは Version Bump ワークフローの PR を経由する（Bundle の version と埋め込みもこの PR で更新される）。
- 初回リリース（まだ npm にパッケージが無い間）は、先に人が手元の `packages/provider` で `npm publish` を実行し、続けて `npx -y npm@^11.10.0 trust github @supermomonga/paseo-harness-provider --file release.yml --repo supermomonga/paseo-harness --allow-publish -y` を実行する必要がある（パスキー認証。エージェントは実行できない）。`npm trust` は npm 11.10 以降にしか無く、mise で入る Node.js 24 の npm（11.9 など）では "Unknown command" になるので、`npx` で新しい npm を使う。Version Bump ワークフローには、リポジトリ変数 `RELEASE_APP_CLIENT_ID` とシークレット `RELEASE_APP_PRIVATE_KEY` の GitHub App が必要。リリースを頼まれたら、この手順をユーザーに案内すること。詳細は `CONTRIBUTING.md` の Releasing を参照。
- プラグインレジストリへの登録は、npm に公開した後に [登録フォーム](https://github.com/getpaseo/plugins/issues/new?template=submit-plugin.yml) から行う。登録後は npm のリリースごとにレジストリ側で更新の PR が作られる。
