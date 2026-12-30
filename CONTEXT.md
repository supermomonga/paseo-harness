# paseo-harness

DeepSeek Harness（dsh）を Paseo 専用のハーネスにするための、dsh 用の Bundle と Paseo 用の Provider Plugin を扱うコンテキスト。

## Language

### 構成要素

**Bundle**:
このリポジトリが配布する dsh の bundle。dsh を Paseo 専用のハーネスに変えるパッチの層を 1 つ持つ npm パッケージ。
_Avoid_: dsh プラグイン、拡張

**Harness Profile**:
Bundle を入れた dsh の profile。Harness Home の中に複数持つことができ、エージェントはそのうち 1 つで動く。最初からあるのは `default` だけで、ほかはユーザーが名前を付けて追加する。画面では「Harness profile」と表記する。
_Avoid_: profile（単独で使うこと）、dsh profile、agent profile（Paseo の別概念）

**Global**:
すべての Harness Profile に共通して効く階層。ここに追加した dsh プラグインは、`default` を含むどの Harness Profile でも必ず使われる。システムプロンプトと Skills は Harness Profile の側で変えられる。モデルや API キーのように、Global にしか無い設定もある。
_Avoid_: shared、共通 profile、ベース

**プロジェクトのデフォルト profile**:
Paseo のプロジェクトごとに設定する、新しいエージェントが使う Harness Profile。設定が無いプロジェクトでは `default` になる。エージェントの作成時に Harness Profile を選んだ場合は、その選択が優先される。
_Avoid_: 前回の profile、既定の profile（`default` と区別できない）

**dsh プラグイン**:
ユーザーが Global か Harness Profile に追加する、dsh の bundle として配布されているパッケージ。npm、Git のリポジトリ、tarball、手元のフォルダーから入れる。
_Avoid_: プラグイン（単独で使うこと。Paseo の plugin と区別できない）、拡張、追加 bundle

**Harness Home**:
Provider Plugin 専用の DSH_HOME。Harness Profile、Route と API キーの設定、セッションを置く。ユーザーが普段使う `~/.dsh` とは別のもの。
_Avoid_: DSH_HOME（単独で使うこと）、`~/.dsh`

**Managed Runtime**:
Provider Plugin が版を固定して入れ、管理する Node.js、dsh、pnpm、`skills` CLI の組。Harness Profile は Node.js と dsh で動き、dsh プラグインは pnpm で、Skill は `skills` で入れる。
_Avoid_: 同梱の dsh、ローカルの dsh

**Provider Plugin**:
このリポジトリが配布する Paseo の plugin で、Provider `paseo-harness` を Paseo に登録するもの。
_Avoid_: ACP ラッパー、アダプター

**Provider**:
Paseo がエージェントを動かす実行系の種類（`claude`、`codex`、`paseo-harness` など）。このコンテキストで「provider」と言えば常にこの意味を指す。
_Avoid_: dsh の LLM の接続先、subagent の実行方式、Web プロバイダを単に「provider」と呼ぶこと

**Route**:
dsh の設定にある、LLM の接続先とモデルの組。Paseo の画面ではモデルの選択肢として並ぶ。
_Avoid_: provider、LLM provider、model provider

### エージェント

**子エージェント**:
Paseo 上で、作成元のエージェントを親として記録されて動くエージェント。`subagent` ツールが作るものは常に `paseo-harness` で動き、Paseo の `create_agent` が作るものは他の Provider でも動く。
_Avoid_: サブエージェント、subagent（ツール名を指す場合を除く）

### ツール

**組み込みツール**:
dsh が標準の profile でエージェントに提供するツール（`bash`、`read`、`subagent` など）。
_Avoid_: 標準ツール、ネイティブツール

**Paseo ツール**:
Paseo がエージェントに渡す MCP サーバーを通じて使えるツール。エージェントの作成、ターミナル、ブラウザー、他の Paseo の plugin が追加したツールを含む。
_Avoid_: Paseo MCP ツール

**置き換えツール**:
組み込みツールと同じ名前と引数を持ち、中身を Paseo の機能で実装した Bundle のツール（例: Paseo の子エージェントを作る `subagent`）。
_Avoid_: ラッパーツール、Paseo 版ツール

### 指示

**Global AGENTS.md**:
Harness Home の `AGENTS.md`。dsh がすべての paseo-harness エージェントに、共用の `AGENTS.md`（既定は `~/.agents/AGENTS.md`）と各リポジトリの `AGENTS.md` と並べて読み込ませる、プロジェクトに依存しない指示。Harness Profile ごとには変えられない。
_Avoid_: グローバルプロンプト、共通プロンプト、CLAUDE.md

### Web の検索と取得

**Web プロバイダ**:
dsh の `web_search` と `web_fetch` が検索や取得を任せる接続先（Exa、TinyFish、直接取得など）。同じ会社のサービスでも、API キーなしで使うものとキーで使うものは別の Web プロバイダとして数える。
_Avoid_: プロバイダ（単独で使うこと）、検索エンジン、Web バックエンド

**直接取得**:
外部のサービスを通さず、dsh が自分で URL にアクセスして取得する Web プロバイダ（dsh の `http`）。
_Avoid_: http プロバイダ、ローカル取得

**検索の順位**、**取得の順位**:
Web プロバイダを試す順に並べ、それぞれにオンオフを付けたリスト。検索と取得で別々に持つ。
_Avoid_: 優先順位リスト、フォールバックチェーン、プロバイダリスト

### Model Router

**Model Router**:
エージェントのモデルとして選べる、名前の付いた Route のリスト（ADR 35）。リクエストごとに、そのとき使える Route のうち優先順位が最も高いものへ送る。モデルの ID は `router/<ID>` で、モデルピッカーには「名前 (Router)」と出る。Router と略してよい。
_Avoid_: モデルルーター、ルーティング設定、フォールバックモデル、magpie

**Route の休止**:
Model Router がある Route を使えないと判断し、回復するまで使わない状態。クォータやクレジットの枯渇ではプロバイダの Route 全部が、一時的な失敗ではその Route だけが休止する。すべてのエージェントで共有する。コードでは `RouteBlock` と呼ぶ。
_Avoid_: ブロック（単独で使うこと）、BAN、クールダウン

**戻るタイミング**:
休止していた上位の Route が回復したとき、Model Router がその Route に戻る時点。次のリクエストか次のターンかを Router ごとに選ぶ。
_Avoid_: 復帰モード、フェイルバック

### Auto memory

**Auto memory**:
エージェントがプロジェクトやプロジェクトのない workspace ごとに残す、会話をまたぐ学びの保管場所。Harness Home の `memory/projects/<project-key>/` にトピックファイルと生成された索引 `MEMORY.md` を置き、モデルは専用の memory ツールだけで読み書きする。project-key は正規化した git ルートか、git でない workspace ではその作業フォルダーのパスから作る。
_Avoid_: メモリー機能、記憶、CLAUDE.md メモリー

**Memory topic**:
Auto memory の 1 ファイル。frontmatter の `name` / `title` / `description` / `metadata.type` / `metadata.modified` と Markdown 本文を持ち、`type` は `user`、`feedback`、`project`、`reference` のいずれか。
_Avoid_: メモリーファイル（索引と区別しない呼び方）、ノート

**Memory panel**:
`/memory` で開く Provider Plugin のパネル。トピックの閲覧・作成・編集・削除、生成索引と使用量の表示、Auto memory と自動抽出の切り替えを行う。
_Avoid_: `/memory` コマンド（パネルそのものを指す場合）、メモリー設定画面
