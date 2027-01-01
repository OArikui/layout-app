# layout-app

Blender 風に画面を**自由に分割・結合**でき、各エリアに**モジュール（窓）**を割り当てられるデスクトップアプリ
(Electron + TypeScript、Windows 10 / 11)。画面は複数の**ワークスペース（タブ）**を持ち、レイアウト・プリセット・
Undo / Redo・別ウィンドウ・日本語 / English に対応する。

- **モジュール**: メモ（Note）、時計（Clock）、情報（Info）、空（Empty）の組み込みモジュール。モジュールパックで
  拡張できる（M1 はパック登録メタデータ・`modulepack.json` の検証・グループ表示・`modulepacks` 保存カテゴリ。
  M2a は `<data>/modulepacks/<packId>/` の読み取り専用ローダーと宣言のみのプレースホルダー表示。
  M2b は設定画面の一覧と有効/無効化（状態は `<modulepacks>/modulepack.state.json`）。
  M2c はフォルダまたは `.lmpack`（zip）の取り込みとアンインストール（確認・置換/ダウングレード警告・
  再起動案内つき、次回起動または再読み込みで反映）。M3a はマニフェストの `assets` / `permissions`
  宣言（`commands` / `settings`、`files` / `network` は予約）を検証・表示する。
  M3b-1 は実行同意（grants、インポート確認＝同意、設定画面で許可/取り消し）、
  `lmpack://` 配信プロトコル、アセット拡張子の許可リストを追加する。
  M3b-2 は同意済みパックをサンドボックス iframe（`allow-same-origin` なし）で実行し、
  MessageChannel 経由の API v1（UI 描画・コマンド・設定の読み取り、[docs/module-api.md](docs/module-api.md)）と
  `keymap[]` 実登録を提供する。M3c-1 は許可の取り消し・無効化・アンインストール・置換を
  実行中のモジュールへ即時反映する（全ウィンドウで停止＋配信停止。許可・有効化・新規
  インポートは再起動後）。M3c-2 は権限 `storage` のモジュール専用ストレージ
  （モジュール別名前空間、上限つき、設定画面で使用量表示・データ削除、
  アンインストールで削除）を追加する。M3c-3 は権限 `network` の宣言（許可ホスト一覧）と
  同意モデル（grant にホストを記録、ホスト追加で再同意）を追加する。M3c-4 は
  同意済みホストへの main 経由 `network.fetch`（DNS 検査＋検査済み IP へ固定接続、
  Cookie なし）を追加する。M3c-5 は権限 `files` のユーザーが選んだファイルの
  読み書き（ネイティブダイアログ＋不透明ハンドル、パスはパックに渡らない、
  テキスト最大 1 MiB、保護パス拒否）を追加する。M4a-1 は権限 `secrets` の
  APIキー保管基盤（宣言・同意・設定画面入力・OS 暗号化保管）を、M4a-2 は
  `network.fetch` へのシークレット注入（宣言ホストへの送信時に main が
  ヘッダへ付与。パックは平文を読めず、有無確認 `api.secrets.has` のみ）を
  追加する。M4b はモジュール単位の権限縮小（`modules[].permissions` は
  パック権限の部分集合、省略は継承。同意はパック単位のまま、設定画面と
  同意ダイアログにモジュール×権限表）を追加する。M4c は権限 `folders`
  のユーザーが選んだフォルダ内の一覧表示とテキスト読み取り
  （読み取り専用、相対パス指定、保護パス・認証情報系 denylist・
  ドライブルート拒否）を追加する。
  [docs/adr/0010-modulepacks.md](docs/adr/0010-modulepacks.md)、
  [docs/design-module-runtime.md](docs/design-module-runtime.md)）。
- **レイアウト操作**: 角ドラッグで分割 / 結合、Ctrl + 角ドラッグで入れ替え、境界ドラッグでリサイズ
  （1/4・1/3・1/2・2/3・3/4 にスナップ、Alt で無効、最小 90px）。境界 / ヘッダー右クリック、
  Shift + F10 のモーダルメニュー。ヘッダーは隠せて、上 / 下の位置と戻る側を記憶する。
- **エリア**: 最大化、エリアフルスクリーン、ウィンドウフルスクリーン、別ウィンドウ複製。
- **ワークスペースタブ**: 名前変更、複製、左右移動、確認つき削除、新規、並べ替え（ドラッグ / Alt + ←→ /
  メニュー）。各変更は 1 Undo ステップ。
- **設定（Settings、`Ctrl+,` / 歯車ボタン）**: 一般（言語・close-to-tray）、外観（テーマ・UI フォント / サイズ・等幅フォント・
  モジュールのグループ表示）、リソース（プリセット・非表示時の解放 / 優先度 / キャッシュ破棄 / モジュールタイマー・GPU・
  実験的低メモリモード・使用量監視）、キーマップ（読み取り専用 + `keymap.json` 上書きの確認）、保存先（Storage）、
  モジュールパック（一覧・状態・エラー表示・有効/無効化・実行の許可/取り消し・取り込み・アンインストール・再読み込み・フォルダを開く）、
  モジュール別設定（時計など）。スキーマ駆動、即時保存、項目 / セクションのリセット、検索。同梱フォント:
  Inter / Noto Sans JP / JetBrains Mono。
- **負荷とメモリ**: ウィンドウ位置を記憶し、トレイに隠れている間は優先度・キャッシュ・モジュールタイマーを設定に従って抑えます。
  `releaseWhenHidden` は保存を確認してから非表示のウィンドウを解放し、表示時にレイアウトと追加ウィンドウを復元します
  （トレイが使える場合のみ）。詳細と実測は [ADR-0009](docs/adr/0009-resource-saving.md)。
- **データ**: レイアウト / プリセット / テーマ / キーマップ / 設定 / ログ / モジュールパックのカテゴリフォルダ
  （モジュールパックの有効/無効状態は `modulepack.state.json`、実行同意は `modulepack.grants.json`、取り込みは隠しステージング/バックアップ経由）。
  一時ファイル + rename の原子的書き込み。
  保存先は設定または `location.json` / `LAYOUTAPP_DATA` / `--data-dir` で変更可。

## 動作要件

- **Windows 10 / 11（x64）**。インストーラー版・ポータブル版ともにインストール不要のランタイム（Electron 同梱）。
- **Linux は現在サポートしていません**（T14 が着地しない限り。配布物も Windows のみ）。
  開発上は破壊しない方針（AGENTS.md）だが、配布・動作保証はまだ。
- 開発には **Node.js 22.22.2**（`.nvmrc`、`package.json` の `engines.node >= 22.22.2`）+ npm + git。

## インストール

[GitHub Releases](../../releases) の各バージョンから **Windows x64** 用の次のどちらかを選びます
（いずれも**未署名**。**SmartScreen** が「Windows protected your PC / 認識されないアプリ」と警告する場合があります。
信頼できるビルドの場合のみ「詳細情報」→「実行」/ *More info → Run anyway* を選んでください）。

| 種類 | ファイル | 備考 |
|---|---|---|
| **インストーラー（推奨）** | `layout-app-<version>-setup.exe` | NSIS アシストインストーラー。インストール先と**データフォルダ**を選択。ユーザー単位（`perMachine: false`）。**アンインストールしてもデータと `location.json` は残ります。** サイレント: `Setup.exe /S /DATADIR="D:\layout-app-data" /D=C:\apps\layout-app`（`/D=` は最後）。 |
| **ポータブル** | `layout-app-<version>-portable.exe` | 単一 exe。データは exe と同じフォルダの `data/`（書き込み可能な場合）。書き込み不可な場所（例 `Program Files`）なら `LAYOUTAPP_DATA` を設定。 |

## データの保存先

**基本フォルダ（base）**の優先順（[ADR-0006](docs/adr/0006-storage-locations.md)、
[docs/packaging.md](docs/packaging.md)）:

1. 環境変数 **`LAYOUTAPP_DATA`**（絶対パス）
2. コマンドライン **`--data-dir=<absolute path>`**（または `--data-dir <path>`）
3. **`location.json`** の `base`
4. ポータブル版の `<exe フォルダ>\data`
5. 既定: `%APPDATA%\layout-app`（Electron `userData`）

- `location.json` は起動時に最初に読む固定ファイル。置き場所: インストーラー版
  `%APPDATA%\layout-app\location.json`、ポータブル版 `<exe フォルダ>\data\location.json`（書き込み可能な場合、
  そうでなければ `userData`）。壊れていても警告 1 回で次の優先順位へ。形式:
  `{ "version": 1, "base": "D:/layout-app-data", "overrides": { "logs": "E:/layout-app-logs" } }`。
- **1・2（`LAYOUTAPP_DATA` / `--data-dir`）が指定されていると `overrides` は無視**されます。
- カテゴリ（各 `<base>/<カテゴリ>`、**Settings > Storage / 設定 → 保存先** でカテゴリ別に変更可）:
  `layouts` `presets` `themes` `keymap` `settings` `logs` `modulepacks`。
- 主なファイル: `layouts/layout.main.json` `layouts/layout.win-*.json` `presets/preset.<name>.json`
  `themes/theme.<name>.json` `keymap/keymap.json` `settings/settings.json`。`modulepacks/<packId>/modulepack.json`
  （+ エントリファイル + 宣言した `assets`）は起動時に検証され、宣言のみ登録される（最大 64 パック、
  マニフェスト 256 KiB、symlink 禁止、sha256 integrity 対応、宣言した権限と asset 件数のみ表示）。
  M2c の設定画面からフォルダまたは `.lmpack`（zip）を取り込み、
  同一 ID は置換（確認・ダウングレード警告・隠しバックアップ経由のロールバック）、アンインストールも可能。
  コードは実行せず、モジュールはパック名・バージョン・説明と「コード実行は未対応」のプレースホルダーになる。
  詳細は [docs/adr/0010-modulepacks.md](docs/adr/0010-modulepacks.md)「M2c 実装メモ」。
- **Settings > Storage（設定 → 保存先）**: 基本フォルダとカテゴリ別フォルダの変更、既存データの**コピー / 移動**
  （上書きは確認、移動はコピー成功後に元を削除、`location.json` は原子的書き込み）、フォルダを開く、
  再起動。`LAYOUTAPP_DATA` / `--data-dir` が指定されている場合は変更不可。変更は**次回起動**から有効。
  インストーラーの Data folder ページ / `/DATADIR` も `location.json` の `base` を書きます。

## キーボードショートカット

以下は **`src/renderer/keymap.ts` の実際の既定キーマップから生成**（`tests/unit/readme-keymap.test.ts` が
ズレを検出。スコープ `tabs` はワークスペースタブにフォーカスがある間、`editor:<id>`（内部名は互換のため
`editor:`）はそのモジュール上のエリアにカーソルが乗っている間だけ）。優先順位: タブ → モジュール固有 →
グローバル。キー入力は**カーソル下のエリア**に働く（ホバーフォーカス）。文字入力中 / IME 変換中は Ctrl / Alt / Meta
付きと F キーのみ（対応コマンドは `whileTyping`）。右クリック / ContextMenu もメニューを開く。

ユーザー上書きは `<keymap カテゴリ>/keymap.json`（既定では
`%APPDATA%\layout-app\keymap\keymap.json`。Settings > Storage でカテゴリの保存先を確認でき、
Settings > Keymap の「フォルダを開く」からも開けます。編集後はアプリを再起動）。
UTF-8（BOM 付きも可）の JSON で、形式は `{ "bindings": [ ... ] }`:

```json
{
  "bindings": [
    { "key": "ctrl+space", "command": null },
    { "key": "x", "command": "refresh", "scope": "editor:info" },
    { "key": "r", "command": null, "scope": "editor:info" }
  ]
}
```

- `key`: 必須。`ctrl+` / `alt+` / `shift+` / `meta+` と 1 つのキー（`a`–`z`、`0`–`9`、`f1`–`f24`、
  `space`、`enter`、`escape`、`tab` など）。
- `command`: 必須。コマンド ID（例: `screen.maximizeArea`、`app.cycleTheme`）または `null`（未割り当て）。
- `scope`: 省略時は `global`。`global` / `tabs` / `editor:<モジュール ID>`（例: `editor:info`。保存 ID は
  組み込みなら `info`、外部モジュールなら `author.pack/module`）。
- `args`: 省略可。コマンドに渡す引数オブジェクト。
- 不正な JSON・形・キー・スコープや不明なコマンド（global / tabs）はその項目だけ無視され、
  Settings > Keymap に警告が表示されます（既定キーは有効のまま）。`editor:<id>` のコマンドは
  実行時にモジュールが解決するため、ここではコマンド名の存在確認を行いません。

<!-- keymap:start -->
| スコープ | ショートカット | コマンド | 引数 |
|---|---|---|---|
| global | Ctrl+Space | `screen.maximizeArea` |  |
| global | Ctrl+Shift+M | `screen.maximizeArea` |  |
| global | Ctrl+Alt+Space | `screen.fullscreenArea` |  |
| global | F11 | `app.toggleWindowFullscreen` |  |
| global | Ctrl+Z | `app.undo` |  |
| global | Ctrl+Shift+Z | `app.redo` |  |
| global | Ctrl+Y | `app.redo` |  |
| global | Ctrl+PageUp | `app.workspacePrev` |  |
| global | Ctrl+PageDown | `app.workspaceNext` |  |
| global | Ctrl+Shift+A | `screen.areaMenu` |  |
| global | Shift+F10 | `screen.contextMenu` |  |
| global | ContextMenu | `screen.contextMenu` |  |
| global | Ctrl+Alt+H | `screen.headerToggle` |  |
| global | Ctrl+Alt+J | `screen.headerFlip` |  |
| global | Ctrl+Alt+N | `screen.areaToWindow` |  |
| global | Ctrl+Alt+T | `app.cycleTheme` |  |
| global | Ctrl+Shift+S | `app.layoutDialog` |  |
| global | Ctrl+, | `app.settings` |  |
| global | Ctrl+0 | `app.resetUiSize` |  |
| global | Ctrl+Q | `app.quit` |  |
| tabs | Left | `workspace.tabFocusPrev` |  |
| tabs | Right | `workspace.tabFocusNext` |  |
| tabs | Alt+Left | `workspace.tabMoveLeft` |  |
| tabs | Alt+Right | `workspace.tabMoveRight` |  |
| tabs | Shift+F10 | `workspace.tabMenu` |  |
| tabs | ContextMenu | `workspace.tabMenu` |  |
| global | Shift+F1 | `screen.setEditor` | `{"editor":"note"}` |
| editor:note | Ctrl+Alt+D | `insertDate` |  |
| global | Shift+F2 | `screen.setEditor` | `{"editor":"clock"}` |
| editor:clock | Space | `toggle24h` |  |
| global | Shift+F3 | `screen.setEditor` | `{"editor":"info"}` |
| editor:info | R | `refresh` |  |
| global | Shift+F4 | `screen.setEditor` | `{"editor":"empty"}` |
<!-- keymap:end -->

## 設定

**Settings（`Ctrl+,`、歯車ボタン、`app.settings`）**。カテゴリ: General（言語 ja / en、close-to-tray）、Appearance
（テーマ `dark` / `dark-contrast` / ユーザーテーマ、UI フォント、UI フォントサイズ 10–24 px（数値は Enter / フォーカス
移動で確定、↑↓ で 1 ずつ、`Ctrl+0` で既定の 12 px に戻す）、等幅フォント、モジュールのグループ表示
`moduleGrouping`: `auto`（登録パックが 2 つ以上ならパック別、1 つならフラット）/ `flat` / `by-pack`）、
Resources（`ready` / `balanced` / `saver` / `custom` プリセット、非表示時のウィンドウ解放 `releaseWhenHidden`、GPU
ハードウェアアクセラレーション、非表示時の優先度低下・キャッシュ破棄・モジュールタイマー、実験的な低メモリモード
（起動時のみ、既定オフ）、2 秒更新のプロセス使用量モニター）、
Keymap（既定 + `keymap.json` 上書きの解決結果、読み込み状態と警告、ファイルの場所、フォーマット説明と例、フォルダを
開く。編集は手動）、Storage（保存先）、Module packs（組み込みと各パックの一覧・状態・警告・宣言権限・asset 件数、有効/無効トグル、
アーカイブ/フォルダの取り込み（確認・置換/ダウングレード警告・権限表示）、アンインストール、変更後の再読み込み、
フォルダを開く。状態は `modulepack.state.json`）、
設定を持つ各モジュール種別（内蔵の時計: 24 時間表示 / 秒表示）。検索、即時適用 / 永続化、項目ごと /
セクション単位のリセット（確認）、IME 対応。保存先は `settings.json` の `app` / `editors.<保存 ID>`（組み込みは
`editors.clock`、外部モジュールは `editors.acme.tools/scratchpad`）。
ウィンドウ間同期なし（ファイル上は last-writer-wins）。モジュールパックのマニフェスト仕様は
[docs/adr/0010-modulepacks.md](docs/adr/0010-modulepacks.md) と `docs/schema/modulepack.schema.json`。
詳細は [ADR-0005](docs/adr/0005-settings.md)、リソース設定と安全性・実測は [ADR-0009](docs/adr/0009-resource-saving.md)。

## 開発

```
git clone … && cd layout-app
node --version   # .nvmrc: 22.22.2
npm ci
npm run dev      # electron-vite dev（BrowserHost の素ブラウザ実行も可）
npm run build    # production build（compile only）
npm run typecheck
npm run lint
npm test         # vitest unit + jsdom
npm run test:e2e # build + Playwright + Electron（全スイート）
# 単一スペック: npx playwright test tests/e2e/smoke.spec.ts
# タイトル:   npx playwright test tests/e2e/smoke.spec.ts -g "title"
```

- 毎コミット前: `typecheck` / `lint` / `test`。UI・操作変更は `test:e2e` も。Conventional Commits。
  ブランチ `task/Txx-name` → PR（`.github/pull_request_template.md`）。規約は [AGENTS.md](AGENTS.md)。
- **重い作業（配布ビルド `npm run pack` / `npm run dist:win` / `npm run dist`、Linux ビルド、full E2E
  matrix、リリース成果物）は GitHub Actions で。手元 PC では実行しない。**
  - `npm run pack` … `electron-builder --dir`（unpacked 確認）
  - `npm run dist:win` … Windows portable + NSIS installer（`release/layout-app-<version>-portable.exe` /
    `layout-app-<version>-setup.exe`）。**CI only。** `npm run dist` は alias。
  - パッケージング詳細: [docs/packaging.md](docs/packaging.md)。リリース手順:
    [docs/RELEASING.md](docs/RELEASING.md)。
- Blender は挙動の参照のみ。Blender のソース / アイコン / アセットはコピーしない（ADR-0002）。

## プロジェクト構成

```
src/
  main/        Electron main（windows, ipc, data, storage, sender...）
  preload/     contextBridge（HostAPI のみ公開）
  renderer/    UI + logic
    layout/    二分木レイアウトの純関数 + Store
    ui/        自前ウィジェット（Button/Dropdown/Menu/TextField/Toggle/Confirm...）
    settings/  スキーマ駆動設定（schema/store/dialog/apply/storage-section/editor-settings...）
    theme/     テーマトークン + 同梱フォント + パレット
    assets/    fonts（Inter / Noto Sans JP / JetBrains Mono + ライセンス）
    keymap.ts  キーマップ（既定 + モジュール + user keymap.json）
    keymap-table.ts  README ショートカット表の生成
    commands.ts コマンド登録 / screen.ts 画面 / topbar.ts / dialog.ts / i18n.ts / module-id.ts / editors.ts ...
  shared/      HostAPI 型 + storage/data-name + modulepack（マニフェスト/ローダー契約）共有
tests/
  unit/        vitest
  e2e/         Playwright + Electron
docs/          設計・要件・ADR・仕様・パッケージ・リリース
build/         アイコン + NSIS include
.github/       CI + PR template
THIRD_PARTY_NOTICES.md  同梱サードパーティ（フォント・Electron 等）のライセンス
LICENSE                アプリ本体のライセンス（GPL-3.0-or-later）
```

## ドキュメント

| | |
|---|---|
| [docs/requirements-v0.1.0.md](docs/requirements-v0.1.0.md) | v0.1.0 完了要件（ヘッダー / 対象外を更新） |
| [docs/DESIGN.md](docs/DESIGN.md) | アーキテクチャ・操作・UI 品質基準・永続化 |
| [docs/adr/](docs/adr/) | 決定記録（ADR-0001…0010） |
| [docs/adr/0010-modulepacks.md](docs/adr/0010-modulepacks.md) | モジュール / モジュールパック（用語・レジストリ・マニフェスト・配布・M2b 有効/無効化・M2c 取り込み/アンインストール・M3a assets/permissions） |
| [docs/schema/modulepack.schema.json](docs/schema/modulepack.schema.json) | `modulepack.json` の JSON Schema |
| [docs/blender-behavior.md](docs/blender-behavior.md) | Blender 由来の挙動仕様（検証状況つき） |
| [docs/packaging.md](docs/packaging.md) | Windows 配布・データ配置・CI packaging |
| [docs/RELEASING.md](docs/RELEASING.md) | リリース手順・rollback |
| [docs/tasks/v0.1.0-tasks.md](docs/tasks/v0.1.0-tasks.md) | v0.1.0 タスク一覧 |
| [docs/e2e-coverage.md](docs/e2e-coverage.md) | E2E カバレッジ監査 |
| [docs/open-questions.md](docs/open-questions.md) | 未決事項 / 解決済み |
| [docs/design-module-runtime.md](docs/design-module-runtime.md) | 将来のモジュールランタイム（§6 hooks） |
| [CHANGELOG.md](CHANGELOG.md) | 変更履歴（Keep a Changelog） |

## English (short)

**layout-app** is a Blender-style desktop app (Electron + TypeScript, Windows 10/11): freely
splittable/joinable areas, one module (window) per area, multiple workspaces (tabs), layouts & presets,
undo/redo, extra windows, schema-driven **Settings** (language ja/en, theme, fonts, module grouping,
keymap view + `keymap.json` overrides, storage locations, per-module options; bundled Inter / Noto Sans JP /
JetBrains Mono), atomic per-category data storage, Japanese-primary docs. Built-in modules: Note, Clock,
Info, Empty. M1 adds module pack metadata, a validated `modulepack.json` schema and a grouped module picker;
M2a adds a read-only loader for `<data>/modulepacks/<packId>/` (validated manifests, collision checks,
declaration-only placeholder modules; no code execution or install UI). M2b adds Settings > Module packs
with per-pack status/warnings, enable/disable toggles persisted in `<modulepacks>/modulepack.state.json`
(corrupt state backed up to `.bak.json`; changes take effect after restart/reload; disabled packs keep
files and settings and their modules show the missing placeholder with saved ids intact). M2c adds
folder/`.lmpack` zip import (confirmation, same-id replacement with downgrade warning and rollback) and
uninstall; M3a adds manifest `assets` and declared `permissions` (`commands` / `settings`; `files` / `network`
reserved) validation and display. M3b-1 adds execution consent grants (import confirmation counts as consent;
allow/revoke in Settings), the `lmpack://` delivery protocol and an asset extension allow-list. M3b-2 runs
consented packs in a sandboxed iframe (no `allow-same-origin`) with bridge API v1 (free-form UI, commands,
read-only settings; see docs/module-api.md) and real `keymap[]` registration. M3c-1 makes
revoking consent, disabling, uninstalling, or replacing a pack stop its running modules immediately
in every window and stop `lmpack://` serving (granting/enabling/fresh imports still apply after
restart). M3c-2 adds per-module private storage behind the `storage` permission (per-module
namespace, quotas, usage display and data deletion in Settings, deleted on uninstall).
M3c-3 adds the `network` permission declaration and consent model (declared allowed
hosts recorded in the grant; adding a host requires re-consent). M3c-4 adds
main-proxied `network.fetch` to granted hosts only (DNS validated, connection pinned
to a validated public IP, certificate verified by host name, no cookies/cache;
system proxy and internal CAs are not supported). M3c-5 adds the `files`
permission: read/write of user-chosen files only (native dialog in main,
opaque single-mode handles, paths never exposed to packs, UTF-8 text up
to 1 MiB, protected directories refused). M4a-1 adds the `secrets`
permission storage foundation (declaration, consent, Settings-only input,
OS-encrypted storage). M4a-2 adds secret injection into `network.fetch`
(main sets the header for declared hosts only; packs cannot read values
and only get the `api.secrets.has` presence check). M4b adds per-module
permission narrowing (`modules[].permissions` is a subset of the pack
permissions, omission inherits; consent stays pack-wide, with a
module × permission table in Settings and the consent dialog). M4c
adds the `folders` permission: list and read text inside a
user-chosen folder only (read-only, relative paths, protected
directories, credential denylist and drive roots refused).
Shortcuts:
`Ctrl+Space` maximize · `Ctrl+Alt+Space` area
fullscreen · `F11` window fullscreen · `Shift+F1…F4` switch module · `Ctrl+Alt+H` hide header · `Ctrl+Alt+J`
flip header side · `Ctrl+Alt+N` area to new window · `Ctrl+Shift+S` layouts · `Ctrl+,` settings ·
`Ctrl+Z` / `Ctrl+Shift+Z` undo / redo; full generated table above. **Linux is not supported yet** (unless
T14 lands).

- Requirements: Windows 10/11; Node.js `.nvmrc` (22.22.2) + npm for development.
- Install: `layout-app-<version>-setup.exe` (NSIS installer, choose data folder, per-user, uninstall
  keeps data) or `layout-app-<version>-portable.exe`. **Unsigned** — SmartScreen may warn; only
  bypass for trusted builds. Silent: `Setup.exe /S /DATADIR="…" /D="…"` (`/D=` last).
- Data: `Settings > Storage`, env `LAYOUTAPP_DATA`, CLI `--data-dir=<absolute path>`, `location.json`
  (`base`, `overrides`); priority `LAYOUTAPP_DATA` > `--data-dir` > `location.json` > portable `data` >
  `%APPDATA%\layout-app`; categories `layouts presets themes keymap settings logs modulepacks`; restart required.
- Develop: `npm ci`, `npm run dev`, `npm run build`, `npm run typecheck`, `npm run lint`, `npm test`,
  `npm run test:e2e`. Packaging (`npm run pack`, `npm run dist:win`) on **GitHub Actions only**.
- Docs: [DESIGN](docs/DESIGN.md) · [ADRs](docs/adr/) · [packaging](docs/packaging.md) ·
  [releasing](docs/RELEASING.md) · [changelog](CHANGELOG.md) · [third-party notices](THIRD_PARTY_NOTICES.md).

## License

**GPL-3.0-or-later**（全文: [LICENSE](LICENSE)）。layout-app は **GNU GPL v3 以降**のフリーソフトウェアです。
Copyright (C) 2026 OArikui。

- **対応するソース**: 各リリースのタグ（例 `v0.2.0`）のコミット、または各 GitHub Release に自動で添付される
  ソースアーカイブ（*Source code (zip)* / *Source code (tar.gz)*）。リポジトリ:
  <https://github.com/OArikui/layout-app>。
- **無保証**: このソフトウェアは**無保証**です。適用法が許す限り、商品性・特定目的への適合性を含め、
  いかなる保証もありません（GPL v3 §15–§17 を参照）。
- 同梱サードパーティ（Inter / Noto Sans JP / JetBrains Mono、Electron / Chromium）はそれぞれの
  ライセンスに従います。詳細は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) と、パッケージ内の
  `LICENSE.electron.txt` / `LICENSES.chromium.html`。アプリ本体の `LICENSE` もパッケージに同梱されます。
  Blender のコード・アイコン・アセットは使用していません。

**English:** layout-app is free software under the GNU GPL v3 or later. Copyright (C) 2026 OArikui.
The corresponding source for any release is the tagged commit (for example `v0.2.0`) and the source
archive attached automatically to each GitHub Release. This software comes with **no warranty**, to
the extent permitted by law.
