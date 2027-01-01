# レイアウトアプリ 設計書(Electron 版)

最終更新: 2027-01-01（v0.3.0 リリース準備、M3c-5 files 権限まで）。前版: 2026-12-24（M2c）、2026-12-20（M1 / T15・T16、v0.2.0）。技術判断は `docs/adr/` を参照。

---

## 1. 目的と要件

| 項目 | 内容 |
|---|---|
| 初期用途 | タスク管理と AI への委任。将来的にオールマイティなソフトにする(自由度は高く保つ) |
| 画面 | Blender のように、画面を自由に分割・結合でき、各エリアに任意のモジュール(窓)を割り当てられる |
| 拡張 | 形式に沿ったモジュールパックを追加すると新しいモジュール(窓)が使え、設定画面からそのモジュールの設定も変更できる（M1〜M2c 実装済み: 登録メタデータ・マニフェスト検証・グループ表示・保存カテゴリ・読み取り専用ローダーとプレースホルダー・有効/無効化 UI・フォルダ/zip のインストールとアンインストール。コード実行は M3 で未実装。詳細は [ADR-0010](adr/0010-modulepacks.md)） |
| 言語 | 日本語 / English。フォント等のカスタマイズ（T12）。将来 Markdown / LaTeX |
| プラグイン | 当面は自分用。信頼しないプラグインは別サンドボックスが必要 |
| OS | **Windows 10 / 11（x64）が主・唯一の配布対象。Linux は現在サポートしない**（T14 が着地しない限り）。コードは壊さない方針。 |
| 品質 | 最優先。Blender の質感(操作感・密度・一貫した見た目)を目指す |
| 開発体制 | 利用者の PC にリポジトリを置き GitHub へ push。実装は主に opencode CLI、Claude は設計・評価(小規模は実装も可) |

## 2. 技術スタック

| 層 | 採用 | 備考 |
|---|---|---|
| 基盤 | **Electron** | ADR-0001。Windows が配布対象。コードは Windows/Linux 共通だが Linux 版は未配布 |
| 言語 | TypeScript(strict) | main / preload / renderer すべて TS |
| ビルド | electron-vite | renderer は Vite + HMR |
| UI | 素の DOM + 自前部品 | Blender 風の自前ウィジェット（`src/renderer/ui/`）。フレームワーク導入は未決（v0.2.0 でも据え置き） |
| テスト | vitest(ロジック + jsdom)、Playwright(Electron の E2E) | E2E は分割/結合/別窓/キー操作まで実アプリで検証 |
| 配布 | electron-builder | **Windows: portable exe + NSIS installer**。Linux AppImage は無効（T14）。 |
| CI | GitHub Actions | `check` は Windows + Ubuntu。`package` / `dist:win` は Windows + `v*` tag / `workflow_dispatch`。**配布ビルドは CI のみ。** |

開発に必要なのは Node.js（`.nvmrc`; 現在 `22.22.2`、`engines.node >= 22.22.2`）+ npm(Rust / MinGW は不要)。`npm ci`。

## 3. アーキテクチャ

```
┌─ main プロセス(Node) ────────────────────────────┐
│ index.ts     起動・終了制御                        │
│ windows.ts   BrowserWindow の生成/復元/閉じる処理   │
│ data.ts      データフォルダの読み書き(原子的)       │
│ ipc.ts       IPC ハンドラ(入力検証つき)             │
│ storage*.ts  保存先解決・移動 / location.json       │
│ sender.ts    IPC sender-page 検証                  │
│ plugins      （未実装）プラグインの走査（将来）      │
└───────────────┬───────────────────────────────────┘
        contextBridge(preload/index.ts: HostAPI as window.layoutHost)
┌───────────────┴───────────────────────────────────┐
│ renderer(sandbox)                                  │
│ main.ts → Store / Screen / Keymap / Commands       │
│ layout/ (純関数の二分木 + Store)  editors.ts       │
│ presets.ts  settings/ (schema-driven)  keymap.ts    │
│ ui/ (自前ウィジェット)  theme/  i18n.ts             │
└────────────────────────────────────────────────────┘
```

### 3.1 レイアウトモデル(M2 から変更なし)

- 二分木 `SplitNode{kind:'split', id, dir:'row'|'col', ratio, a, b}` /
  `AreaNode{kind:'area', id, editor, state, header?, headerSide?}`。座標は 0..1 に正規化。
- `header` は **`top | bottom | hidden`**（`HeaderMode`、省略時は `top`）、
  `headerSide` は隠したヘッダーを戻す側（**`top | bottom`**、省略時は `top`）。ヘッダーは隠しても側を
  記憶し、復元は元の側へ。古い保存データに `headerSide` がなくてもそのまま読める（未知の値は破棄）。
  `setHeader` は `header` / `headerSide` を同期。`revealHeader` / `flipHeader` は純関数。
  `header === 'hidden'` のとき `headerSide` が戻る側を持つ（`header` は表示状態 + 表示時の側、
  `headerSide` は隠した側の記憶。`headerSide` に `hidden` は入れない）。
- 操作は純関数: `splitArea` / `joinAreas` / `swapAreas` / `setEditor` / `resizeSplit` / `setHeader` / `revealHeader` / `flipHeader` / `cloneWithNewIds` / `singleAreaRoot`。
- 結合は幾何的に判定(辺を完全に共有する場合のみ)。Undo/Redo はワークスペース全体の JSON スナップショット(最大 100)。
- ワークスペースの移動・削除・複製も同じ履歴に載る(この 3 操作だけは選択中タブも一緒に戻す)。

### 3.2 HostAPI(Host 層。差し替えの境界)

`kind / windowLabel / load / save / remove / list / dataPath / storageInfo / previewStorage / setStorage / pickFolder / openFolder / restart / listWindows / openWindow / applyResources / appMetrics / setFullscreen / isFullscreen / onFlush / onNotice / onBeforeQuit / quit`

- `ElectronHost`: preload（`src/preload/index.ts`）が `contextBridge.exposeInMainWorld('layoutHost', host)`
  で公開し、IPC で main に渡す。renderer は `window.layoutHost`（`createHost()`）。renderer から
  Electron / Node への直接 import は禁止。
- `BrowserHost`: `vite` 単体のブラウザ実行用(localStorage)。UI 開発とテストで使う。保存先変更は
  非対応、`setStorage` は拒否。
- 型定義は renderer と preload で共有する（`src/shared/host.ts`、`src/shared/storage.ts`）。
  記憶データは `HostAPI` の `load/save/remove/list` + カテゴリ別 routed data store。
- `ElectronHost` の `onBeforeQuit`: main が quit 時に全ウィンドウへ `host:before-quit`、preload が
  全ハンドラ完了後に `host:before-quit-done`、main は全返答 or 1.5 s で終了。保存は各ウィンドウ。

### 3.3 リソース節約とウィンドウのライフサイクル（T15 / T16）

- **設定**: `settings.json` の `resources.*`（`mode` プリセット `ready` / `balanced` / `saver` / `custom`、
  `releaseWhenHidden`、`hardwareAcceleration`、`lowerPriorityWhenHidden`、`backgroundEditors`、
  `trimMemoryWhenHidden`、実験的な `lowMemoryMode`）。既定は `balanced`。プリセット選択は全項目を書き込み、
  個別項目の変更は `mode` を `custom` にする。スキーマ・検証・プリセットは `src/shared/resources.ts`。
- **起動時のみ**: `hardwareAcceleration` と `lowMemoryMode` は main が `readStartupSettings()` で同期読みし、
  `app.whenReady()` 前に適用する（GPU 無効化 / Chromium `enable-low-end-device-mode` + V8
  `--optimize-for-size`）。設定画面に再起動ボタンを表示。`LAYOUTAPP_DISABLE_GPU=1` /
  `LAYOUTAPP_LOW_MEMORY=1` は診断用の明示上書き。`lowMemoryMode` は既定・全プリセットで無効。
- **非表示時の効果**: 全ウィンドウが非表示（`BrowserWindow.isVisible()` が全員 false）の間だけ、
  プロセス優先度を下げ（復帰時に戻す）、HTTP / コードキャッシュを 1 回破棄し、`backgroundEditors` に応じて
  モジュールタイマーを止める（`run` はウィンドウが生きて非表示の間だけ継続。リリース後はタイマー自体が消える）。
- **解放（`releaseWhenHidden`）**: 設定時間後に全ウィンドウへ flush を要求し、1.5 s のバリアで全員の
  保存成功を確認してから、ウィンドウ位置（`layouts/window.<label>.json`、400 ms デバウンス、画面外補正）を
  保存し、最後にウィンドウを破棄する。flush / geometry 保存の失敗、タイムアウト、ウィンドウクローズでは
  破棄せず 10 s 後に再試行する。**トレイが利用できない場合は解放しない**（復帰手段を失わない）。
  表示（トレイ、二重起動、`activate`）は main を再作成し、renderer が追加ウィンドウを復元する。
  失敗時は新規レイアウト + ステータス通知にフォールバックする。
- **監視**: `HostAPI.appMetrics()` は main の `app.getAppMetrics()` を有限数へ整形して返す（種別ごとの
  プロセス数・ワーキングセット MB・CPU %、合計、`windowsReleased`）。Settings > Resources を開いている間
  だけ 2 秒ごとに取得し、離れる / 閉じると停止する。テレメトリ・ネットワーク通信はない。
- **安全規則**: 保存未確認のウィンドウは破棄しない / トレイなしで解放しない / 位置保存失敗で破棄しない /
  終了中は close-to-tray をバイパスし、保存待ち 1.5 s + 強制終了フォールバック 3 s を使う。
  詳細と実測は [ADR-0009](adr/0009-resource-saving.md)。

### 3.4 コマンドとキーマップ(M2 から変更なし)

- 操作はすべてコマンドとして登録する(`screen.maximizeArea` など)。
- スコープは `global`、`editor:<モジュールID>`(保存 ID。互換のため内部名は `editor:`)、`tabs`(ワークスペースタブにフォーカスがある間だけ)。キー入力はカーソル下のエリアに働く(ホバーフォーカス)。優先順は「タブ → モジュール固有 → グローバル」。
- 文字入力中・IME 変換中は、Ctrl/Alt/Meta 付きと F キーのみ受け付ける(コマンドに `whileTyping` が必要)。
- ユーザー上書きはデータフォルダの `keymap/keymap.json`(`command: null` で解除)。

## 4. 操作仕様(Blender 風)

挙動の根拠は Blender のソースを読んで `docs/blender-behavior.md` に記録する(ADR-0002)。コードはコピーしない。

| 操作 | 動作 |
|---|---|
| 角ドラッグ | 分割(方向と角の位置で新エリアの側が決まる) |
| 角から隣へドラッグ | 結合(ドラッグ元が広がり、カーソル下が消える) |
| Ctrl+角ドラッグ | 入れ替え |
| 境界ドラッグ | リサイズ。1/4・1/3・1/2・2/3・3/4 にスナップ(Alt で無効)、最小 90px |
| 境界/ヘッダー右クリック | メニュー。分割・結合・入れ替えはモーダル(プレビュー追従、クリック確定、Esc/右クリック取消) |
| エリアヘッダー | ヘッダー右上の最大化ボタンの隣に「隠す」ボタン。上ヘッダーは ▴、下ヘッダーは ▾(折りたたみ先を向く)。隠しても側を覚えており、表示ボタンは戻る側の端(上/下)に出る(上ヘッダーは ▾、下ヘッダーは ▴)。表示すると元の側に戻り、フォーカスはモジュール選択へ。 |
| ワークスペースタブ | タブのドラッグ、Alt+←/→ で並べ替え。←/→ はフォーカス移動(roving tabindex、`role=tablist/tab`、`aria-selected`)。右クリック / Shift+F10 / ContextMenu で名前変更・複製・左/右へ移動・削除(最後の 1 つは無効、削除は確認)・新規。空のタブ帯の右クリックは新規のみ。 |

既定キー（主要; **完全な自動生成表は [README](../README.md#キーボードショートカット)**、
元は `src/renderer/keymap.ts`、ズレ防止は `tests/unit/readme-keymap.test.ts`）:
Ctrl+Space / Ctrl+Shift+M(最大化)、Ctrl+Alt+Space(エリアフルスクリーン)、F11(ウィンドウ全画面)、
Ctrl+Alt+H(ヘッダー表示/非表示)、Ctrl+Alt+J(ヘッダー上下反転 / 隠した側の反転)、Shift+F1〜F4
(モジュール切替)、Ctrl+Alt+N(別窓複製)、Ctrl+Shift+A(エリアメニュー)、Ctrl+Shift+S(レイアウトダイアログ)、
Ctrl+PageUp/Down(ワークスペース)、Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y(Undo/Redo)、Ctrl+,(Settings)、
Ctrl+Alt+T(テーマ)。タブにフォーカスがある間だけ、←/→(タブ間フォーカス)と Alt+←/→(タブ移動)、
Shift+F10 / ContextMenu(タブメニュー)が `tabs` スコープで有効。ヘッダーの隠す / 表示は `Ctrl+Alt+H`。

## 5. UI 品質基準(Blender の質感)

1. **自前部品**: OS ネイティブの `select` / `input type=...` / OS ダイアログを in-app UI に使わない。
   実装済み: Button / Dropdown / Menu / TextField / Toggle / Confirm + type-ahead + focus restore、
   スキーマ駆動の数値フィールド等。ボタン・ドロップダウン・メニュー・トグル・タブ（ワークスペース）
   などはキーボード操作とフォーカス表示を統一。未実装: 専用 slider / list widget。**禁止なのは
   native look と OS dialog; own widgets で代替。** テーマトークン + `:focus-visible`。
2. **密度**: 小さな文字(12〜13px 相当)、狭い余白、低い角丸、細い境界線。情報量を優先する。UI 文字サイズは設定で 10〜24px に変更でき、ヘッダーや行の高さが追従する。
3. **フォント**: **Inter / Noto Sans JP / JetBrains Mono** を同梱（WOFF2、フルグリフ、OFL ライセンス;
   `THIRD_PARTY_NOTICES.md` + `src/renderer/assets/fonts/*-LICENSE.txt`）。OS 差をなくす。UI フォント・
   サイズ・等幅フォントは Settings → Appearance。既定 UI `Inter` + `Noto Sans JP`, mono
   `JetBrains Mono`。ライセンス表示はパッケージ内 `THIRD_PARTY_NOTICES.md`。
4. **テーマ**: すべての色・寸法を CSS 変数(デザイントークン)で定義。標準はダーク。テーマ切替
   （`dark` / `dark-contrast` / user themes `themes/theme.<name>.json`）と外観設定（T12）。
5. **性能**: ドラッグ中は **60fps (p95 frame <= 20 ms)**。レイアウト再計算とレンダラの書き換えを最小化。
   配置は **absolute `left/top/width/height`**（`setRect`; `left/top` または `transform` でも要件充足だが
   実装は `left/top`）+ 1 rAF / frame の更新、DOM は毎 move 再構築しない。`ResizeObserver` で通知。
   Split/join/swap は軽量オーバーレイのみ。P1 real-app 実測（CI windows; 12 clocks; a/b/c; median p95
   **15.7 ms**; max <= 50; `docs/adr/0007-drag-positioning.md`）。
6. **入力**: IME 変換中にショートカットを発火させない（`e.isComposing`）。ホバーフォーカスとキーボード
   フォーカスの区別を明確にする。文字入力中は Ctrl/Alt/Meta 付き + F キーのみ（`whileTyping`）。
   `contextmenu` / Shift+F10。ワークスペースタブは roving tabindex + tablist。
7. **高 DPI**: 1px 線やアイコンが高 DPI でぼやけない。DPR=2 CSS ピクセル検査; 画素単位チェックは手動。
8. **フィードバック**: モーダル操作は常にプレビューとステータス表示を出し、Esc でいつでも取消できる。

## 6. 永続化とマルチウィンドウ

保存先の優先順: ① 環境変数 `LAYOUTAPP_DATA` ② コマンドライン `--data-dir=<パス>` ③ `location.json` の `base` ④ ポータブル実行時の exe 隣の `data`(electron-builder の `PORTABLE_EXECUTABLE_DIR`)⑤ `app.getPath('userData')`。① と ② はプロセス全体の指定なので、カテゴリ別の `overrides` は無視する(ADR-0006)。

`location.json` は保存先より前に同期で読む固定の設定ファイルで、`userData`(ポータブルの `data` が書き込める場合はその中)に置く。壊れていても警告 1 回で既定に戻り、起動は止めない。型は `{ version: 1, base?, overrides? }`。

カテゴリは `layouts / presets / themes / keymap / settings / logs / modulepacks` で、既定は `<base>/<カテゴリ>`。設定 → 保存先でフォルダを変更でき、既存データの移動・コピーはコピー成功後に `location.json` を原子的に書き、移動を選んだ場合だけ元ファイルを消す。変更は次回起動から有効。

| ファイル | 内容 |
|---|---|
| `layouts/layout.main.json` | メインウィンドウのレイアウト |
| `layouts/layout.win-*.json` | 追加ウィンドウ(次回起動時に復元) |
| `layouts/window.<label>.json` | ウィンドウ位置・最大化・フルスクリーン（T16。`version: 1`、画面外は既定位置へ補正） |
| `presets/preset.<名前>.json` | 保存したプリセット |
| `themes/theme.<名前>.json` | ユーザーテーマ |
| `keymap/keymap.json` | ユーザーのキー上書き |
| `settings/settings.json` | アプリ共通設定(外観・モジュール設定)。v1 は `{ version, app, editors }`。`settings.bak` は壊れた JSON の退避 |
| `logs/log.*.json` | 予約カテゴリ。v0.2.0 でも未使用（app はここに書かない）。 |
| `modulepacks/<packId>/` | モジュールパックのインストール先（M2a は読み取り専用走査、M2c から書き込み対応。取り込み中の `.staging-*` と置換時の `.backup-*` は隠しフォルダ）。 |
| `modulepacks/modulepack.state.json` | 無効化したモジュールパック ID（M2b。`{ version: 1, disabled: [...] }`、原子的書き込み、壊れた場合は `.bak.json` に退避して全有効で起動）。 |

- 書き込みは一時ファイル → rename。保存名は検証し、カテゴリのフォルダの外へ出さない。
- 別窓化は、複製した単一エリアのレイアウトを新しい窓用ファイルに書いて `BrowserWindow` を生成する。追加ウィンドウを単独で閉じるとそのレイアウトは破棄する。
- メインを閉じる = 既定ではトレイに隠す(close-to-tray、既定 `true`、Settings > General で変更可)。`Ctrl+Q`・トレイメニューの終了・close-to-tray 無効時のメインクローズはアプリ終了で、`before-quit` で全ウィンドウに保存を要求し、完了を待って(上限 1.5 秒)終了する。保存がタイムアウトしても終了しない場合は 3 秒後に強制終了するフォールバックがある(ADR-0008)。トレイは表示/非表示/終了、初回非表示の通知を持ち、二重起動は既存ウィンドウを表示する(単一インスタンス)。
- ウィンドウ位置は `layouts/window.<label>.json` に保存し、起動時に接続ディスプレイ上（80x40 px 以上の重なり）を確認してから復元する。非表示が続く場合は `releaseWhenHidden` により、layout flush と位置保存の成功を確認してからウィンドウを破棄できる（トレイが使える場合のみ）。表示時は main を再作成し、renderer が追加ウィンドウも復元する。設定・安全規則・実測は [ADR-0009](adr/0009-resource-saving.md)。

## 7. セキュリティ方針

- renderer: `contextIsolation: true` / `nodeIntegration: false` / `sandbox: true`、CSP を設定、外部ナビゲーションを禁止。
- preload は最小の API(HostAPI)のみ公開する。IPC の引数は main 側で必ず検証する。
- プラグインは当面「自分用」の信頼を前提にする。信頼しないプラグインを扱う場合は、別途サンドボックス(iframe/Worker + 権限)を設計する。

## 8. モジュール / モジュールパック設計（M1〜M3c-5、M4a-1、M4a-2、M4b、M4c 実装済み）

用語: **モジュール**はエリアに置く 1 つの窓機能、**モジュールパック**は複数モジュールをまとめる配布単位。
ユーザー向け文言は module / モジュールを使い、内部識別子（`EditorDef` など）は互換のため残す（後日の改名一覧は
[docs/open-questions.md](open-questions.md)）。決定の全文は [ADR-0010](adr/0010-modulepacks.md)。

**現在実装済み（M1）**: モジュールパック基盤。

- レジストリ `src/renderer/editors.ts`: 組み込みパック `builtin`（`組み込み` / `Built-in`）と
  `ModulePackDef`。`EditorDef.packId`（省略時 `builtin`）、`listPacks()` / `listEditorsByPack()` /
  `getPack()` / `registerPack()`。組み込み登録は冪等。テスト専用フック
  `registerModulePackForTests` / `clearModulePacksForTests` はファイル・ネットワークを読まず、
  プレースホルダ要素だけを登録する。
- 修飾 ID `src/renderer/module-id.ts`: 内部 ID は `<packId>/<moduleId>`。保存 ID は
  組み込みを従来どおり素の `note` / `clock`、外部パックを `acme.tools/scratchpad` にする。
  レイアウト読み込みでは旧素 ID・`builtin/<id>` を組み込みへ正規化し、保存では組み込みを素の ID に戻す。
  設定キー `editors.<保存 ID>`、設定カテゴリ `editor:<保存 ID>`、キーマップスコープ
  `editor:<保存 ID>` も同じ規則（`editor:clock` は不変）。
- モジュール選択のグループ表示: 設定 `moduleGrouping`（`auto` / `flat` / `by-pack`、既定 `auto`）。
  `auto` は登録パックが 2 以上なら `by-pack`、1 つなら `flat`。`Dropdown` は非選択のグループ見出し
  （`role="group"` + `aria-labelledby`）を持て、矢印・Home/End・タイプアヘッドは見出しと無効項目を飛ばす。
  フラット表示の既存 DOM / ID は不変。エリアヘッダーのモジュール選択が使用する。
- マニフェスト: `modulepack.json` の JSON Schema `docs/schema/modulepack.schema.json` と純粋検証器
  `src/shared/modulepack.ts`（`validateModulePack` / `parseModulePack`、DOM/Node 非依存）。ID 規則
  （`author.name`・`builtin` 予約）、ja/en 名・タイトル、semver、`apiVersion: 1`、モジュール一覧
  （一意 ID・セグメント単位で検査する安全な相対 `.js` エントリ・大小文字/記号キー対応のショートカット/
  キーマップ・T12 設定）、宣言のみの `permissions`、明示ファイル一覧の `assets`、任意の `integrity`（sha256）を
  検証し、未知フィールドを全階層で拒否する。配列上限（`modules` 64・`keymap` 64・`settings` 32 節・節あたり
  `fields` 64・フィールドあたり `options` 64・`assets` 256・`permissions` 2）は検証器の `too-many` と
  スキーマの `maxItems` が一致。
  先頭の UTF-8 BOM（U+FEFF）だけを除去してから JSON 解析する。スキーマと検証器の判定一致は ajv を使った
  共有コーパスの単体テストで確認し、スキーマで表現できない規則は除外リストに理由付きで明記する。
  エラーは `path` / `code` / メッセージを持つ。
- 配布・保存: 開発時はフォルダ、配布物は単一 zip の `.lmpack`。M2c でフォルダ/zip の検証・展開・
  リンク禁止・サイズ/件数上限・検証後の配置を実装済み（詳細は M2c 節）。保存先カテゴリ `modulepacks` を追加
  （`<base>/modulepacks`、Storage 画面に表示、`modulepack.` 名はこのカテゴリへ）。
- **M1 の対象外**: パック走査、`import()`、インストール/アンインストール UI、コード実行、権限の許可・強制。
  `permissions` は宣言の検証のみ（M3a で語彙を `commands` / `settings` に変更、`files` / `network` は予約）。

**M2a 実装済み: 読み取り専用ローダーと宣言のみのプレースホルダー**:

- main の `src/main/modulepacks.ts`（`scanModulePacks`）が、ルーティング済みカテゴリ
  `<modulepacks>/<packId>/` を非同期 I/O で走査する（同期 FS 呼び出しなし、欠落フォルダは 0 件、最大 64 パック）。
  各フォルダで symlink/junction・特殊ファイルを拒否し、フォルダ名 = `manifest.id`、`modulepack.json` は
  256 KiB 上限（先頭 UTF-8 BOM 可）で `parseModulePack` / `validateModulePack` に通す。宣言された全
  `module.entry` が通常ファイルとして存在すること、任意の `integrity`（sha256、`Map` で `__proto__` 等も安全に扱う）を
  検証する。結果は `{ dirName, status, manifest?, errors: [{path,code,message}], warnings }` で、不正な 1 パックが
  他パックや起動を妨げない。
- 衝突規則: パック ID（大小文字無視のフォルダ名含む）の重複は辞書順で最初の有効フォルダを採用し、以降は
  `duplicate-pack` で invalid。ショートカットは `normalizeCombo` で正規化し、グローバル/タブ既定・組み込み
  モジュール（`Shift+F1…F4`）・先行パックと衝突した場合だけそのショートカットを外して warning を付け、パック自体は
  ok のままにする。`modules[].keymap[]` は M3 まで登録しない（スキーマ検証のみ、未知コマンド警告なし）。
- `HostAPI.listModulePacks()` は引数なしの IPC `host:modulepacks-list`（既存 sender 検証、`BrowserHost` は `[]`）。
  コードやファイル内容は返さず、検証済みマニフェストと診断のみ。preload は最小の invoke 1 本。
- renderer の `registerDeclarativePack(manifest)` がパック情報とモジュールを `EditorDef` として登録する
  （`shortcut` は衝突解決後、`settings` はマニフェストの `SettingSection[]` を変換し `editors.<packId>/<moduleId>` に保存）。
  `create()` はコードを import/評価/実行せず、パック名・バージョン・モジュール ID・説明と
  「このモジュールのコード実行は未対応です(今後対応予定)」/ 英語の通知だけを表示する宣言のみのプレースホルダー。
  スタイルはテーマトークンのみ。
- 起動時に `registerBuiltinEditors()` の後、キーマップ/画面構築の前に `listModulePacks()` を await して ok パックを登録する。
  読み込み失敗時は警告 1 回で組み込みのみで継続する。未導入/不正/削除済みパックを参照するレイアウトは保存 ID を
  書き換えず既存の `editor.missing` プレースホルダー（ピッカーは ⚠）になる。パックを戻すと再起動で復元される。
- 起動時のスキャン時間は `html[data-modulepacks-ms]` に記録する（E2E の起動影響確認用）。

**M2b 実装済み: 設定画面のモジュールパック一覧と有効/無効化（コード実行なし）**:

- 状態ファイル `src/main/modulepack-state.ts`: `<modulepacks>/modulepack.state.json` に
  `{ version: 1, disabled: [packId, ...] }`。書き込みは一時ファイル + rename、一覧/切替は
  コントローラのキューで直列化。壊れた JSON・不明バージョン・読み込み失敗は警告 1 回で全有効に戻し、
  元ファイルを `modulepack.state.bak.json` に退避、次回書き込みまで本体は変更しない。無効 ID は
  正規化（有効 ID のみ・大小文字無視で重複排除・最大 64）、`builtin` は保存しない。
- `listModulePacks()` は `{ packs, warnings }` を返し、各パックに `enabled` を付与。無効パックも
  走査・検証して一覧に載せる（不正なら `invalid` のまま）。衝突規則（重複 ID・ショートカット）は
  有効パックだけが対象で、無効パックはショートカットを占有せず、衝突による除去も受けない。
- 新 IPC `setModulePackEnabled(packId, enabled)`（`host:modulepacks-set-enabled`、引数検証 + 既存
  sender 検証）。戻り値は `{ ok: true }` または `{ ok: false, reason }`
  （`invalid-pack-id / builtin / unknown-pack / too-many / write-failed / unsupported`）。
  `unknown-pack` は現在のデータパスで有効な `ok` パックとして存在しない場合。64 件超は
  `too-many`。`BrowserHost` は `unsupported`。
- 起動時はスキャン結果からカタログを作り、`enabled: false` のパックを登録しない。無効・不正・
  未導入のモジュールを参照するレイアウトは保存 ID を保持したまま `editor.missing` にし、理由別の
  ローカライズ文言を表示（ピッカーは ⚠）。再読み込みは再取得・再登録のみで、既存レジストリは消さない。
- 設定 → モジュールパック: 組み込み → 各パックの順で状態・エラー・警告・有効トグル（組み込み/不正は
  無効化不可）を表示。変更後は再起動案内と再読み込みボタン、切替失敗時はチェックを戻して理由を表示。
  空状態・フォルダを開く操作あり。文言は ja/en、色はテーマトークンのみ。起動計測属性
  `html[data-modulepacks-ms]` は E2E 起動時（`e2e=1`）のみ設定する。

**M2c 実装済み: モジュールパックのインストール/アンインストール（コード実行なし）**:

- main の `src/main/modulepack-import.ts` がフォルダまたは単一 zip `.lmpack` を検証し、
  `<modulepacks>/.staging-<random>/<packId>/` にステージングする。renderer へはパスや
  ファイル内容を渡さず、メタデータと使い捨てトークン（main メモリ、10 分、同時最大 4 件）
  だけを返す。確認時にステージングを再検証し、既存パックは prepare 時と同じ方法
  （manifest 直接読み）で version を比べて変化を検出する（entry 欠落等の不正な既存
  パックも置換でき、ダウングレード警告も出る）。同一 ID は隠しバックアップ
  （`.backup-r-<packId>-*`）へ退避してからフォルダを置き換え、失敗時はロールバック。
  新規導入時は配置後に残った無効状態を消し（失敗したら配置を戻す）、置換時は
  有効/無効状態を保持する。起動時に `.staging-*` を削除し、置換バックアップは
  対象フォルダが無ければ復元・あれば削除、アンインストール用バックアップ
  （`.backup-u-<packId>-*`）は常に削除する。
- `.lmpack` は `yauzl@3.4.0` で読み、通常ファイルの無圧縮/deflate のみ許可。アーカイブ
  64 MiB、ファイル 32 MiB、合計 128 MiB、1024 エントリ、深さ 16、圧縮率 100、マニフェスト
  256 KiB を上限とする。暗号化・symlink/特殊エントリ・絶対/トラバーサル/バックスラッシュ・
  重複/大小文字衝突・ファイル/フォルダ衝突・マニフェスト欠落・未参照ファイル・
  不正 UTF-8/マニフェスト・整合性/CRC/サイズ不一致を拒否する。単一の最上位フォルダ直下に
  `modulepack.json` があるアーカイブは、そのフォルダを剥がしてから同じ検証を適用する
  （深い入れ子や複数ルートは拒否）。フォルダ取り込みも同じ検証とサイズ上限を使う。
- IPC は prepare / confirm / cancel / uninstall を追加し、既存の sender 検証と引数検証を
  維持する。アンインストールは `builtin`・不正 ID・symlink/junction・カテゴリ外パスを拒否し、
  フォルダを隠しバックアップへ移してから無効状態を消し（失敗したら戻す）、最後に
  バックアップを削除する。installer と状態コントローラは同一キューを共有し、
  インポート/アンインストールとトグル・一覧取得が競合しない。設定画面でも実行中は
  トグル・再読み込み・取り込み・アンインストールを無効化する。zip エントリ名は
  UTF-8 前提で、非 ASCII 名は UTF-8 フラグ必須。Windows 予約名と 255 バイト超
  セグメントも拒否する。
- 設定画面に取り込み（アーカイブ/フォルダ）とアンインストールを追加。取り込みは既存の
  確認ウィジェットで名前・バージョン・作者・ID・モジュール数を示し、置換/ダウングレード警告を
  表示する。失敗理由はローカライズし、成功後は再起動案内と再読み込みを出す。アンインストール
  成功時は `SettingsStore` が `editors.<packId>/...` を大小文字無視で原子的に削除して保存する。
  `BrowserHost` は `unsupported` を返す。パックのコードは依然として import/評価/実行しない。
- `yauzl`（MIT）と `pend`（MIT）を `THIRD_PARTY_NOTICES.md` に追加。E2E 用の取り込み
  上書き環境変数 `LAYOUTAPP_E2E_MODULEPACK_IMPORT` は main が E2E モード（`e2e=1`）のときだけ
  有効にする。

**M3a 実装済み: マニフェストの `assets` / `permissions` 宣言（コード実行なし）**:

- `assets?: string[]`（最大 256、`apiVersion` は 1 のまま加算的変更）: 通常ファイルを 1 つずつ明示する
  パック相対パス。安全パス・先頭末尾空白なし・グロブ文字なし、完全一致および大小文字無視の重複を
  `duplicate`、`modulepack.json` / `modules[].entry` との大小文字無視の衝突を `asset-conflict` で拒否する。
  `integrity.files` の対象にでき、ハッシュ検証される。省略時は空配列と同じで既存マニフェストは有効。
- `permissions?: string[]`（最大 2、重複不可）: 受理値は `commands` / `settings`。`files` / `network` は
  予約語として `reserved-permission`、それ以外は `invalid-permission`。M1 の暫定語彙は置き換え。
  宣言の検証のみで許可・強制はしない。
- ローダーは各 asset を `lstat`（symlink 拒否）・通常ファイル・存在・`MAX_MODULE_PACK_FILE_BYTES`・
  合計サイズ上限で検証し、欠落は `missing-asset` で invalid。`listModulePacks()` の各結果に
  メタデータ `permissions` と `assetCount` のみ追加（パスや中身は返さない、invalid は `[]` / `0`）。
- インポーターは `assets` を参照済みファイル許可集合に加え、未宣言ファイルは従来どおり
  `unreferenced-file`。欠落は専用理由 `missing-asset`（サイズ超過は `file-too-large` / `total-too-large`）。
  確認ダイアログ用 summary に `permissions` を追加。設定画面は権限と asset 件数のみ表示（ja/en）。
- M3b で iframe サンドボックス（`allow-same-origin` なし）と `keymap[]` 実登録、M3c でファイル/ネットワーク
  API と予約権限の有効化を予定。詳細は ADR-0010「M3a 実装メモ」。

**M3b-1 実装済み: 実行同意・`lmpack://` プロトコル・アセット拡張子許可リスト（コード実行なし）**:

- `assets` の拡張子は小文字の許可リスト（画像/フォント/json/txt/md/csv/css/js/mjs）のみ。
  それ以外は `unsupported-asset-type`。許可リストは shared の単一表（拡張子→固定 MIME）で、
  JSON Schema とプロトコル配信が同じものを使う。ローダーはエントリ/assets の実名の大文字小文字
  完全一致を確認し、エラー済み asset の integrity ハッシュ計算をスキップする。
- 実行同意 grants は main 所有の `modulepack.grants.json`（`{version:1, grants:{...}}`）。
  破損時は全パック未同意＋`.bak` 退避。実行可否は「valid・有効・宣言権限 ⊆ 付与権限・
  grant のバージョンがマニフェストと完全一致」（権限が空でも grant 必須）の純粋関数で
  判定し、一覧には `consent` メタデータのみ返す。フォルダが消えたパックの grant は
  一覧走査時に掃除する（grants 破損時・走査打ち切り時は掃除しない。invalid パックは
  フォルダ名で存在扱い）。IPC は `(packId, granted)` のみで renderer は権限を渡せない。
  インポート確認で grant を記録し、アンインストールで消す（ロールバックは正確な
  スナップショット復元、復元失敗は `console.warn`）。
  設定画面で同意状態の表示（無効時は「許可済み(無効)」）・許可（確認ダイアログ）・
  取り消しができ、反映は再起動後。
- `lmpack://<packId>/...` は起動時スナップショット（valid・有効・同意済み）の宣言ファイル
  だけを配信する。シェルは空の枠＋nonce CSP（SDK 埋め込みは M3b-2）。traversal・
  エンコード悪用・大文字小文字不一致・未同意/無効/未知パック・GET/HEAD 以外は拒否し、
  毎回 `lstat` で symlink・通常ファイル・サイズ上限を確認する。ホスト CSP には
  `frame-src lmpack:` のみ追加。iframe 作成・コード実行・`keymap[]` 登録は M3b-2。
  詳細は ADR-0010「M3b-1 実装メモ」と `docs/design-module-runtime.md` §9。

**M3b-2 実装済み: サンドボックス iframe 実行・ブリッジ API v1・`keymap[]` 実登録**:

- valid・有効・同意済みパックだけが実モジュールとして登録され、エリアごとに 1 iframe
  （`sandbox="allow-scripts"` のみ、不透明オリジン、`allow=""`、`referrerpolicy="no-referrer"`、
  `lmpack://<packId>/?module=<id>`）で動く。未同意パックは同意が必要な旨のプレースホルダ。
  エリアを閉じる/切替で dispose、非表示で `lifecycle.visible`。
- シェルに nonce 付きベース CSS（テーマトークンのフォールバック）と SDK
  （`src/main/modulepack-sdk.js`、`?raw` 埋め込み）を入れ、SDK は親からの `lm:init` を
  1 回だけ受けてエントリを import し `activate(api)` を呼ぶ。api は
  packId/moduleId/lang/root/theme/assetUrl/commands/settings/log と
  テーマ・言語・可視性・dispose 購読。グローバル露出なし。詳細は `docs/module-api.md`。
- ブリッジ v1 は MessagePort 上の `{v:1,id,kind,method,params?,result?,error?}`。
  `commands.register/unregister`（権限 `commands`）、`settings.get`（自モジュール値のみ
  読取専用、権限 `settings`）、`log.write`（権限なし・長さ制限）。host→iframe は
  `command.invoke` / `settings.changed` / `lifecycle.visible` / `lifecycle.dispose` /
  `theme.changed` / `lang.changed`。形状・長さの厳格検証、200msg/s レート制限
  （洪水で切断）、10 秒タイムアウト、5 秒 ping / 15 秒無応答で再読み込み・無効化つき
  オーバーレイ。純粋ロジックは `src/renderer/modulepack-bridge.ts` に分離。
- `keymap[]` は host コマンド `module:<保存ID>:<command>`、スコープ `editor:<保存ID>` で
  実登録。未登録コマンドは警告のみで無動作、グローバル束縛と衝突するキーはそのキーだけ
  無効化して設定画面の診断に表示、`keymap.json` 上書きが最優先。iframe 内の未処理・
  非 IME キーはホストへ転送する。
- 他パックのアセット読み取りは、起動ごと・パック別トークンを URL に入れる
  （`lmpack://<host>/<token>/<path>`、シェルに埋め込み、`api.assetUrl()` で生成）ことで
  拒否する。CSP の host-source はカスタムスキームを 1 ホストに固定できず、不透明
  オリジンのリクエストには Referer も無いため。Referer がある場合のホスト照合も併用。
  スキームは `corsEnabled` で登録し、不透明オリジンからのモジュール import を
  シェル CSP の範囲で許可する。
- 隔離プローブ（無限ループ、`@probe`、通常 CI 除外）でホスト応答性を実測する。
  結果は `docs/open-questions.md`。

**実行 API（v0.2.0 済み）**: `EditorDef` は任意 `settings?: SettingSection[]` を持てる。
`EditorContext.settings`（`get/onChange`、購読は `Screen` が dispose 時に解除）。スキーマから設定画面を
自動生成し、保存は **`editors.<保存 ID>`（種別単位）**。未登録のモジュール ID を含むレイアウトは壊さず
代替表示。組み込みモジュール（note / clock / info / empty + 時計設定など）もこの API を通る。

**M3c-1 実装済み: 取り消し・無効化・アンインストール・置換の即時反映**:

- 同意の取り消し、無効化、アンインストール、同一 ID の置換が確定したら、共有キューの
  内側でレジストリからパックを除外し（以降シェル/アセットは 404）、全ウィンドウへ
  `host:modulepacks-unload` を通知する。各ウィンドウは実行中インスタンス（iframe・
  ブリッジ・タイマー）を破棄し、理由つきの再起動プレースホルダ（再読み込みボタンなし）
  を出す。保存レイアウトのモジュール ID は壊さない。失敗・ロールバック時は止めない。
- 許可・有効化・新規インポートは従来どおり次回起動で反映（登録が起動時のため）。
  レジストリへのライブ追加は意図的に無い。
- main は最新の付与権限を同期取得できる（`currentGrantedPermissions`、取り消し後は空）。
  今後の副作用のある能力（ストレージ/ファイル/ネットワーク）は呼び出しごとに
  main がこれで確認し、renderer 由来の権限は信用しない。

**M3c-2 実装済み: モジュール専用ストレージ（権限 `storage`）**:

- パックごとに 1 ファイル（`modulepack.data.<packId>`、モジュール別名前空間）。
  キー 128 文字、1 値 256 KiB、1 モジュール 512 キー、1 パック 5 MiB
  （値のシリアライズバイト合計）。超過は `quota-exceeded`。
- 書き込みは 500ms デバウンス・原子保存・終了時フラッシュ、共有キュー整合。
  破損時は `.bak` 退避して空扱い・警告 1 回。
- 権限判定は main（配信中レジストリ＋現在の付与権限）。取り消し・無効化・
  アンインストール・置換の直後から拒否。置換・無効化・取り消しでは保持、
  アンインストールと設定画面の「データを削除」で削除（使用量バイト表示）。
- 再付与・再有効化・置換後のパックはこの起動では配信されず、新しい
  ウィンドウでも再起動プレースホルダになる（`servedThisLaunch`）。

**M3c-3 実装済み: ネットワーク権限の宣言と同意**:

- 権限 `network` とマニフェスト `network?: { hosts }`（宣言時のみ必須、
  1〜8 件の完全一致ホスト名。小文字 ASCII のみ、ワイルドカード・ポート・
  IP リテラル・`localhost`・`.local` 等は不可）。`files` は予約のまま。
- 許可ホストは grant に記録する（`hosts`、昇順）。実行可否は宣言権限 ⊆
  付与権限に加えて宣言ホスト ⊆ 付与ホストを要求し、手置きパックの
  マニフェスト書き換えでホストを広げても再同意なしには実行されない。
  ホスト追加は再同意、減少は実行可。main は `currentGrantedHosts` で
  現在の付与ホストを同期取得できる。
- 純粋ポリシー（`src/shared/network-host.ts` +
  `src/main/network-policy.ts`）: ホスト検証、URL 正規化（https のみ・
  443・userinfo/フラグメントなし・IDN 拒否）、完全一致判定、解決先 IP
  分類（私用/ループバック/リンクローカル等を遮断、IPv4-mapped/NAT64/
  6to4 は埋め込み v4 で判定）。
- インポート確認・実行許可確認・設定画面のパック行に許可ホスト一覧を
  表示する（置換時は新規追加ホストを明示）。

**M3c-4 実装済み: `network.fetch`（main 経由、方式 A）**:

- ブリッジ method `network.fetch`（権限 `network`）と SDK
  `api.network.fetch(url, init?)`。iframe の CSP は従来どおり直接通信不可。
- main（`src/main/modulepack-network.ts`）が配信中レジストリ＋現在の付与
  権限を確認し、URL を正規化して **grant ホスト**への完全一致を要求する。
  DNS は main が解決し、全アドレスが公開でなければ拒否。接続は Node
  `https` で検査済み IP に固定し、SNI・証明書検証はホスト名（検証は
  無効化しない）。システムプロキシ・社内 CA は非対応（方式 A の制限）。
- メソッド GET/HEAD/POST/PUT/PATCH/DELETE、ヘッダ denylist
  （Host/Cookie/Origin/Referer/Content-Length/Transfer-Encoding/Upgrade/
  Connection/Proxy-*/Sec-*/Accept-Encoding/User-Agent）、最大 32 件。
  body 文字列最大 1 MiB（GET/HEAD 不可）、応答最大 2 MiB で打ち切り、
  UTF-8 テキスト、`set-cookie` は返さない。Cookie 送受信・キャッシュなし。
  リダイレクト手動最大 5 回・各ホップ再検証・ホスト変更で
  Authorization を落とす。タイムアウト既定 30 秒（1〜60 秒、全体）。
- 制限: パック毎同時 4・全体同時 16・パック毎 60/分。進行中は
  packId 毎に AbortController で追跡し、取り消し・無効化・アンイン
  ストール・置換の onUnload で中断（`disposed`）。ログは
  packId/method/host/status/bytes のみ。
- 同意内容の照合（A0）: 同意ダイアログ表示内容（バージョン・権限・
  ホスト）を renderer が期待値として渡し、main の再スキャンと完全一致
  したときだけ記録する。不一致は `changed` で何も記録せず、renderer は
  告知して一覧を再読込する。記録値は常に main のスキャン値。

**M3c-5 実装済み: `files`（ユーザーが選んだファイルの読み書き）**:

- 権限 `files` を有効化（予約権限は空に。`reserved-permission` の仕組みは
  将来用に残す）。マニフェストに追加フィールドは無く、新規宣言は既存の
  宣言 ⊆ 付与判定で再同意が必要。設定画面・確認ダイアログの表示は
  「ユーザーが選んだファイルの読み書き（選択ダイアログ経由のみ）」。
- ブリッジ method `files.open` / `files.save` / `files.readText` /
  `files.writeText` / `files.release` と SDK `api.files.*`（ダイアログ待ちの
  タイムアウト 10 分）。パックはパスを指定できず、選択は常に main の
  ネイティブダイアログ（IPC 送信元ウィンドウを親に）。返るのは不透明
  ハンドル（`fh_` + base64url 乱数 16 バイト）と basename のみ。ハンドルは
  読み取り用／書き込み用の一方、パック＋モジュール束縛、起動中のみ有効、
  1 パック最大 32 件 LRU。ダイアログタイトルは renderer がマニフェスト名と
  ロケールから組み立て、非表示モジュール・非フォーカスウィンドウからは
  開けない。
- main（`src/main/modulepack-files.ts`、ダイアログ/fs 注入可能）が配信中
  レジストリ＋現在の付与権限を確認し、操作ごとに realpath・lstat で
  選択ファイル／親フォルダの差し替え（シンボリックリンク）を再検証する。
  保護パス（データディレクトリ＋各カテゴリ、インストール先、
  `process.resourcesPath`）は読み書きとも `path-denied`（realpath 比較、
  Windows/macOS は大小文字無視）。保存先は実行系拡張子 denylist・
  代替データストリーム・末尾ドット/空白を拒否。`suggestedName` と
  `accept` は厳格検証（書き換えなし）。
- テキストのみ UTF-8 最大 1 MiB（読みは上限+1 バイトまで、不正 UTF-8 は
  `invalid-encoding`、BOM 除去）。書き込みは同フォルダ一時ファイル＋
  rename、失敗時は一時ファイル削除。ダイアログ乱用対策: 全体同時 1、
  パック毎 10/分、3 回連続キャンセルで 30 秒 `rate-limited`。表示中の
  停止は結果破棄（`disposed`）、onUnload で全ハンドル失効。ログは
  packId/op/ハンドル先頭 6 文字/バイト数のみ。


**M4a-1 実装済み: `secrets`（APIキー保管の基盤。注入は M4a-2）**:

- 権限 `secrets`（`network` 必須）。マニフェスト `secrets[]`（最大 8 件、
  id は `/^[a-z][a-z0-9_-]{0,31}$/` 一意、ja/en ラベル、送信先ホスト
  1〜8 件で宣言済み `network.hosts` のサブセット）を宣言時のみ必須とする。
  grant に `secrets: [{id, hosts}]`（id 昇順・hosts ソート済み）を記録し、
  宣言 ⊆ 付与でなければ実行不可（追加・ホスト拡大は再同意）。同意の
  期待値照合（A0）にも secrets を含める。
- 保管は main の `src/main/modulepack-secrets.ts`。`modulepack.secrets.<packId>.json`
  に `{version:1, entries:{id: base64(safeStorage.encryptString(value))}}` を
  即時・原子的（temp + rename）に書く。app ready 後かつ
  `isEncryptionAvailable()` が真、Linux では backend が `basic_text` /
  `unknown` でない場合のみ利用可。それ以外は `unavailable` で保存しない
  （削除だけは常時可能）。破損ファイルは未設定扱いでバックアップせず削除。
  復号は注入時の `resolve()` のみ・キャッシュなし、復号失敗はエントリ削除
  して未設定扱い。状態確認は復号せず有無のみ返す。
- 入力は設定画面のみ（pack 詳細の「シークレット」欄。password 入力、保存前に
  DOM から値を消す）。IPC は host renderer 専用で pack ブリッジには出さない。
  main が自分のスキャンから有効・有効化済み・同意済み・宣言 id を確認する
  （削除だけは有効な pack が id を宣言していればよく、無効化中・未同意でも可能）。
  同意ダイアログに各シークレット名・送信先ホストと「pack自身は値を読め
  ません」を表示。注意書きは Windows ユーザーアカウント単位の保護である旨。
- ライフサイクル: 同意取り消し・アンインストール・データ削除で全削除。
  置換/再同意では宣言から消えた id とホスト縮小で grant と合わなくなった
  id を削除（拡大は同意のもとで保持）。新規インポートは既存エントリを全削除。
- 値は印字可能 ASCII のみ保存できる（M4b で制限。ヘッダとして送れない
  値は保管時に拒否し、既存の非 ASCII 値は初回 `resolve` で削除）。

**M4a-2 実装済み: シークレット注入と `api.secrets.has`**:

- `network.fetch(url, { auth: { secret, header, prefix } })` で、main が
  送信直前に復号してヘッダへ付与する。パックは平文を受け取らない。
  付与は hop ごとに再評価し、シークレットの付与済み ∩ 宣言済みホスト
  に含まれる場合のみ（範囲外の初回 hop は `host-not-allowed`、
  リダイレクト hop はヘッダなしで継続し、範囲内に戻れば再注入）。
  未設定・復号不可・暗号化利用不可は `secret-unavailable`。復号後の
  再確認で、待機中の取り消しを取りこぼさない。値はログ・エラー・
  応答に出ない。
- `api.secrets.has(id)` は宣言済み id の有無のみ返す（値は返す API は
  無い）。未設定と OS 暗号化利用不可は区別しない（どちらも `false`）。
  パック毎 120 回/分のレート制限（M4b）。
- 脅威モデル: 宣言ホストがヘッダを反映する場合や運営者がパック作者と
  同一の場合は値を取得され得る。信頼境界は同意ダイアログのホスト。
  Basic 認証・クエリ/ボディ注入は非対応（open-questions）。

**M4b 実装済み: モジュール単位の権限縮小**:

- `modules[].permissions?` はパック権限の部分集合（違反はマニフェスト
  不正）。省略は全継承、`[]` は無権限。同意・grant はパック単位のままで、
  縮小のみのため再同意は不要。ホスト範囲もパック単位のまま。
- 実効権限は（モジュール宣言 ?? パック宣言）∩ 付与済み。bridge と
  main の両方で判定し、main は配信中スナップショットから宣言を導く
  （`network.fetch`/`auth`、`secrets.has`、`files`、`storage` に
  moduleId を通す）。設定画面と同意ダイアログにモジュール×権限表。
  全モジュール縮小宣言で未使用のパック権限があれば診断警告。
- 真のモジュール単位同意・grants v2 は 0.5.0 以降（open-questions）。

**M4c 実装済み: `folders`（ユーザーが選んだフォルダ内の一覧表示と
テキスト読み取り、読み取り専用）**:

- 権限 `folders` を追加（語彙は 7 件。同意文言 ja「選んだフォルダ内の
  一覧表示とテキスト読み取り」/ en "List and read text inside a
  user-chosen folder"）。マニフェストに追加フィールドは無く、新規宣言は
  既存の宣言 ⊆ 付与判定で再同意が必要。設定画面・同意ダイアログ・
  インポート確認・モジュール×権限表は共通語彙から自然に載る。
- ブリッジ method `folders.open` / `folders.list` / `folders.readText` /
  `folders.release` と SDK `api.folders.*`（ダイアログ待ちのタイム
  アウト 10 分）。パックは絶対パスを指定できず、選択は常に main の
  ネイティブダイアログ（`openDirectory`、IPC 送信元ウィンドウを親に）。
  返るのは不透明ハンドル（`fd_` + base64url 乱数 16 バイト）と
  basename のみ。以後は `/` 区切りの相対パス（要素の `.`/`..`/空/
  `:`/`\`/制御文字/Windows 予約名/末尾ドット・空白は不正、深さ 16・
  全体 512 文字・要素 255 文字まで）で指す。ハンドルはパック＋
  モジュール束縛、起動中のみ有効、1 パック最大 8 件 LRU。他者の
  ハンドルは存在を漏らさず `invalid-handle`。
- main（`src/main/modulepack-folders.ts`、ダイアログ/fs 注入可能）が
  配信中レジストリ＋現在の付与権限＋モジュール宣言（M4b）を確認し、
  操作ごとに `realpath(join(root, rel))` が字句的 join と一致すること
  （経路にシンボリックリンク／ジャンクション無し、ルート差し替え含む）
  と、ルート配下・保護パス外であることを再検証する。ドライブルート
  （`C:\`、`/`、UNC 共有ルート）と、保護パス自身・その配下・それを
  含む祖先フォルダの選択は `path-denied`。パス比較は `files` と共通化
  し、両方とも `fs.realpath.native` 基準に統一した（8.3 短縮名対応）。
- 一覧は 1 階層のみ・名前順・最大 1000 件（超過は切り捨てず
  `quota-exceeded`）。`size` はファイルのみ。リンク・特殊ファイルは
  一覧に出さない。読み取りは UTF-8 テキスト最大 1 MiB（上限+1 読み、
  不正 UTF-8 は `invalid-encoding`、BOM 除去）、読み取り量はパック毎
  32 MiB/分（超過 `rate-limited`）。
- 認証情報系 denylist（`.ssh` `.gnupg` `.aws` `.azure` `.kube`
  `.env*` `id_rsa*` `*.pem` `*.key` `*.pfx` `*.kdbx`、大小文字無視）は
  相対パスのどの要素に当たっても `readText` を `path-denied` にする。
  親の一覧には名前と kind が出るが、そのディレクトリへ降りることも
  できない。認証情報ディレクトリ自体（`.ssh` 等）やその配下を
  ルートとして選ぶことも拒否する（M4d）。ホームディレクトリ自体は
  userData を含むため選べない（祖先拒否が優先。サブフォルダを選ぶ）。
  realpath から open までは check-then-act（`files` と同じ前提）。
  読み取り中に権限を失った場合は `disposed` でテキストを返さない。
- ダイアログガード（全体同時 1、パック毎 10/分、3 回連続キャンセルで
  30 秒、表示中の停止は `disposed`）は `files` と共通化して予算を
  共有する。非表示モジュール・非フォーカスウィンドウからは開けず、
  タイトルは renderer がマニフェスト名とロケールから組み立てる。
  onUnload で全ハンドル失効。ログは packId/op/ハンドル先頭 6 文字/
  バイト数のみ。

**未実装（将来）**: フォルダへの書き込み・再帰一覧・mtime 等の
メタデータ、バイナリ・読み書き両用ハンドル・ハンドルの永続化、
より強い隔離（別プロセス等）。

マニフェストは `modulepack.json`（[ADR-0010](adr/0010-modulepacks.md)、JSON Schema + 検証器）を
基準にする:

- `id` / `name` / `version` / `apiVersion` / `minAppVersion` / `modules[]` / `assets?` / `permissions?` / `integrity?`
- `modules[]`: `id`・`title`(ja/en)・`entry`・`shortcut`・`keymap`・`settings?: SettingSection[]`
- `SettingField` は `boolean | enum | string | number | font`、ja/en `label` / `description`、`default`、
  `options` / `min` / `max` / `step`。ラベルは ja/en record（i18n key は現状不可; open-questions）。
- モジュールは `EditorDef` 形式で登録。配置案: `modulepacks/<packId>/modulepack.json` + エントリのモジュール;
  main が走査し renderer が `import()`（専用プロトコル経由）。詳細は `docs/design-module-runtime.md`。

### 8.1 モジュールの可視性とタイマー（実装済み; v0.1.0 API + v0.2.0 現行）

モジュールは `EditorContext` 経由でだけタイマーを作る。`window.setInterval` などを直接呼ばないこと(隠れたモジュールが動き続ける原因になる)。

- `ctx.isVisible(): boolean` — そのエリアが現在見えているか。最大化で隠れた、非アクティブワークスペース(未マウント)、サイズ 0、ウィンドウが非表示/最小化の場合は `false`。
- `ctx.timers.setInterval(fn, ms, options?)` / `setTimeout(fn, ms)` / `requestAnimationFrame(fn)` — 不透明な id を返す。`clear(id)` で停止。隠れている間はコールバックが止まり、表示時に再開する。
  - `setInterval` の `catchUp` は既定 `'once'`(再開時に表示更新のため 1 回だけ即時実行)。`'none'` で無効。
  - `setTimeout` は一時停止時の残り時間を保持する。モジュールの破棄時に全タイマーが自動でクリアされる。
- `EditorInstance.onVisibilityChange(visible)` — 状態が実際に変わったときだけ呼ばれる。隠れた状態でマウントした場合はマウント直後に `false` が渡る。破棄後は呼ばれない。

```ts
import type { EditorContext, EditorInstance } from '../editors';

export function create(ctx: EditorContext): EditorInstance {
  const box = document.createElement('div');
  const tick = (): void => {
    box.textContent = new Date().toLocaleTimeString();
  };
  tick();
  const id = ctx.timers.setInterval(tick, 1000); // 隠れると停止、復帰時に 1 回だけ更新
  return {
    el: box,
    onVisibilityChange: (visible) => box.classList.toggle('paused', !visible),
    dispose: () => ctx.timers.clear(id),
  };
}
```

T07b で `src/renderer/ui/` に自前ウィジェット(Button / Dropdown / Menu / TextField / Toggle)を追加した。
すべてテーマトークンと `:focus-visible` を使い、ポップアップは単一のオーバーレイに置く。
`Toggle`(`role=switch`)は T12 のスキーマ駆動設定で Boolean 項目に使っている。

### 8.2 設定（T12 + T13 + v0.2.0; 実装済み。プラグイン API ではなく `EditorDef` / `ModulePackDef` hook）

設定は 1 つのダイアログ(`Ctrl+,` / 歯車ボタン `app.settings`)に集約する。左のカテゴリ一覧(一般・外観・
リソース・キーマップ・保存先・モジュールパック・設定を持つ各モジュール種別)と、右のスキーマ描画ペインで構成する。現状は
組み込み + 登録された `EditorDef.settings`（M2a の宣言パックも含む）と M2b/M2c のモジュールパック管理ペイン
（有効/無効化、状態・エラー表示）。パックのコード実行は §8 のとおり M3b-2 以降サンドボックス iframe で実装済み。

- スキーマ: `SettingField`(`boolean | enum | string | number | font`、ja/en ラベル・説明、既定値、`options`/`min`/`max`/`step`)と `SettingSection`。`src/renderer/settings/schema.ts` の `defaultsOf` / `coerce` / `isModified` / `matches` は純粋関数で単体テストする。数値は範囲にクランプし、型違い・未知の enum は既定値へ戻す。検索は両言語のラベル・説明を対象にする。
- 保存: `settings/settings.json` の `{ version: 1, app, editors }`。アプリ設定は `app`、モジュール設定は `editors.<保存 ID>`(エリア単位ではなく種別単位; 組み込みは `editors.clock`、外部は `editors.acme.tools/scratchpad`)。読み込み時にスキーマで検証し、壊れた JSON は `settings.bak` に退避して既定値で起動する。旧 `{ theme }` 形式は `app.theme` へ移行する。保存はデバウンスして 1 回にまとめ、既存の原子的書き込みを使う。
- 外観: テーマは `listThemeNames()`(ユーザーテーマ含む)から選択し、`loadTheme` で即時適用する(`Ctrl+Alt+T` と同じ経路)。フォントは `--font-ui` / `--font-mono` / `--font-size-ui` に即時反映する。フォント名は `; { } url(`・制御文字・改行・200 文字超を拒否する。モジュール選択のグループ表示 (`moduleGrouping`: `auto` / `flat` / `by-pack`) もここで設定し、変更はヘッダーの選択肢へ即時反映する。
- モジュール: `EditorDef.settings?: SettingSection[]` を任意で宣言すると、その種別のカテゴリが増える。`EditorContext.settings.get(key)` / `onChange(listener)` を提供し、購読は `Screen` がモジュール破棄時に必ず解除する。内蔵の時計は 24 時間表示と秒表示に使う。
- 操作: カテゴリは矢印キー(roving tabindex)で移動、Tab はダイアログ内に閉じ込め、Esc で閉じて元のフォーカスへ戻す。変更は即時保存し、項目ごとのリセットとセクション単位のリセット(確認あり)を持つ。IME 変換中はショートカットを発火しない。最後のカテゴリはメモリ上で覚える。
- キーマップは読み取り専用(既定と `keymap.json` 上書きの解決結果、ファイルの場所、フォルダを開く)。編集 UI は将来の課題。保存先は T13 の画面をこのシェルへ移した。
- 複数ウィンドウ間の設定同期は未実装。各ウィンドウは自分の変更を即時反映し、他ウィンドウとはファイル上の last-writer-wins になる。

## 9. リポジトリ構成

```
layout-app/
  .github/workflows/ci.yml    CI（check matrix + e2e + package）
  .github/pull_request_template.md
  docs/                       DESIGN / requirements-* / adr/ / schema/ / blender-behavior / packaging / RELEASING /
                              e2e-coverage / open-questions / tasks / design-module-runtime / design-theme
  src/main/                   Electron main（index, windows, ipc, data, storage*, sender, window-logic）
  src/preload/                contextBridge（HostAPI のみ; `window.layoutHost`）
  src/renderer/
    layout/                   二分木純関数 + Store
    ui/                       自前ウィジェット
    settings/                 schema / store / dialog / apply / storage / editor
    theme/                    テーマ + fonts
    assets/fonts/             Inter / Noto Sans JP / JetBrains Mono + OFL
    keymap.ts commands.ts screen.ts topbar.ts dialog.ts presets.ts i18n.ts keymap-table.ts module-id.ts ...
  src/shared/                 HostAPI + storage + data-name + ipc + window-label + modulepack
  tests/unit/ tests/e2e/
  build/                      icon + NSIS include
  electron-builder.yml electron.vite.config.ts package.json
  AGENTS.md                   コーディングエージェント規約（canonical）
  AGENT.md                    one-line pointer → AGENTS.md
  README.md CHANGELOG.md THIRD_PARTY_NOTICES.md LICENSE（GPL-3.0-or-later）
```

## 10. 移行ノート（Tauri 版 M2 → Electron; 完了。v0.1.0 出荷済み）

| M2 | Electron 版（現行） |
|---|---|
| `src/layout/*`, `keymap.ts`, `commands.ts`, `screen.ts`, `store.ts`, `presets.ts`, `dialog.ts`, `topbar.ts` | `src/renderer/layout/{types,geometry,ops,store}.ts`, `src/renderer/{keymap,commands,screen,presets,dialog,topbar}.ts`（layout は純関数 + store を `layout/` 配下へ。import 調整。レイアウトモデルは M2 から変更なし + `headerSide` 追加 + ワークスペース操作追加） |
| `host.ts`(TauriHost) | renderer `HostAPI`（`src/shared/host.ts`）; `ElectronHost` = preload `contextBridge` `window.layoutHost` + `src/main/ipc.ts`; `BrowserHost`（localStorage）維持 |
| `src-tauri/src/lib.rs` | `src/main/{index,windows,ipc,data,sender,window-logic,storage,storage-move,storage-resolve}.ts` |
| `capabilities/default.json` | 不要（代わりに IPC の引数検証・sender-page 検証・preload の最小公開） |
| jsdom スモークテスト | vitest（unit + jsdom）+ Playwright Electron E2E + packaged smoke + installed smoke |
| bat/PowerShell の環境構築 | 不要(Node のみ; `.nvmrc` + `npm ci`)。README の手順 |
| データ配置（T13） | カテゴリフォルダ `layouts/presets/themes/keymap/settings/logs` + `location.json`。**旧 pre-T13 データ（`layout.main.json` を base 直下に置いていた開発チェックアウト）は自動移行なし。** v0.1.0 は T13 適用後に出荷。移行は手動コピー。 |
| 設定（T12 + v0.2.0） | schema-driven `settings.json` `{version,app,editors}`; legacy `{theme}` → `app.theme`; corrupt → `settings.bak`; per-type module settings; keymap read-only + `keymap.json`. |

データ移行の現行注意（docs/packaging.md「T13 note」）: pre-T13 開発データがある場合のみ手動で
`layouts/` 等へ移動。リリース済み v0.1.0 / v0.2.0 からの自動 migration は追加しない。

## 11. ロードマップ

| 版 | 内容 |
|---|---|
| **v0.1.0（出荷済み; tag `v0.1.0`）** | M2 相当を Electron へ移行 + 品質基準 + CI + E2E + packaging + configurable storage（T01–T13; `docs/requirements-v0.1.0.md`; unsigned Windows portable + NSIS; **Linux 未配布**） |
| **v0.2.0（出荷済み; tag `v0.2.0`）** | UI-1 header hide + workspace tabs（rename/duplicate/move/delete/reorder + undo）; UI-2 header side; T12 schema-driven settings + module settings + appearance/fonts + module grouping + keymap view + storage shell; S1 CI/validation/WOFF2/release hygiene; T09 E2E coverage; docs + release prep + third-party notices. |
| **v0.3.0（リリース準備中; version 0.3.0; 未 tag）** | モジュールパック実行基盤（M1〜M3c-5: ローダー、取り込み/アンインストール、実行同意、サンドボックス iframe + ブリッジ API v1、ライブ失効、storage / network / files 権限）; T15 tray / close-to-tray / single instance / hard-exit fallback; T16 リソース節約（プリセット、画面外補正つき位置保存、非表示時の解放・優先度・キャッシュ破棄・タイマー制御、低メモリ実験設定、使用量監視）。キーマップ編集 UI、Markdown/LaTeX モジュール、テーマ拡充は未実装。 |
| **v0.4.0（リリース準備中; version 0.4.0; 未 tag）** | シークレット保管・注入（M4a-1/M4a-2: 注入専用、パックは平文を読めない）、モジュール単位の権限縮小（M4b）、ユーザーが選んだフォルダの読み取り専用アクセス（M4c）。v0.3.0 も未 tag のため、タグ付け順は owner 判断。 |
| 以降 | タスク管理モジュール、AI 委任、**Linux 版の配布（T14）** |

## 12. 未決事項

現在の未決・owner 決定は [docs/open-questions.md](open-questions.md)。ここでは分類のみ:

- **Product**: タスクデータ保存形式（JSON vs SQLite; タスク管理モジュール前）; Blender アイコン/
  アセットのライセンス（現状使用なし）; code signing; auto-update; UI framework 再評価（据え置き）。
- **License**: resolved 2026-12-13 (L1) — GPL-3.0-or-later (`LICENSE`); see
  [docs/open-questions.md](open-questions.md).
- **Drag positioning**: resolved by [ADR-0007](adr/0007-drag-positioning.md); real-app CI p95/max
  measured; `left/top` retained; requirement allows `left/top or transform` + p95 <= 20; no renderer
  change. See [docs/open-questions.md](open-questions.md).
- **Future**: per-area settings; settings broadcast; keymap rebind; font enumeration; plugin manifest /
  sandbox; `sessionData` relocation; Linux（T14）. 詳細と re-date は open-questions。
