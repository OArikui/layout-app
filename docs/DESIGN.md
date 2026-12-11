# レイアウトアプリ 設計書(Electron 版)

最終更新: 2026-11-29 / 前版: Tauri 版(M2 時点)。技術判断は `docs/adr/` を参照。

---

## 1. 目的と要件

| 項目 | 内容 |
|---|---|
| 初期用途 | タスク管理と AI への委任。将来的にオールマイティなソフトにする(自由度は高く保つ) |
| 画面 | Blender のように、画面を自由に分割・結合でき、各エリアに任意のエディタ(窓)を割り当てられる |
| 拡張 | 形式に沿ったモジュール(プラグイン)を追加すると新しい窓が使え、設定画面からその窓の設定も変更できる |
| 言語 | 日本語 / English。フォント等のカスタマイズ。将来 Markdown / LaTeX |
| プラグイン | 当面は自分用 |
| OS | Windows が主。Linux 版を将来作るときに大変にならないこと |
| 品質 | 最優先。Blender の質感(操作感・密度・一貫した見た目)を目指す |
| 開発体制 | 利用者の PC にリポジトリを置き GitHub へ push。実装は主に opencode CLI、Claude は設計・評価(小規模は実装も可) |

## 2. 技術スタック

| 層 | 採用 | 備考 |
|---|---|---|
| 基盤 | **Electron** | ADR-0001。Windows/Linux で同一の Chromium |
| 言語 | TypeScript(strict) | main / preload / renderer すべて TS |
| ビルド | Vite(renderer)+ electron-vite または同等 | 開発サーバは HMR |
| UI | 素の DOM + 自前部品(当面) | Blender 風の自前ウィジェット。フレームワーク導入は v0.2 で再評価 |
| テスト | vitest(ロジック)、Playwright(Electron の E2E) | E2E は分割/結合/別窓/キー操作まで実アプリで検証 |
| 配布 | electron-builder | Windows: portable exe / Linux: AppImage |
| CI | GitHub Actions | Windows + Ubuntu のマトリクス |

開発に必要なのは Node のみ(Rust / MinGW は不要)。

## 3. アーキテクチャ

```
┌─ main プロセス(Node) ────────────────────────────┐
│ app.ts       起動・終了制御                        │
│ windows.ts   BrowserWindow の生成/復元/閉じる処理   │
│ data.ts      データフォルダの読み書き(原子的)       │
│ ipc.ts       IPC ハンドラ(入力検証つき)             │
│ plugins.ts   プラグインの走査(v0.2〜)              │
└───────────────┬───────────────────────────────────┘
        contextBridge(preload.ts:HostAPI を公開)
┌───────────────┴───────────────────────────────────┐
│ renderer(sandbox)                                  │
│ main.ts → Store / Screen / Keymap / Commands       │
│ layout/ (純関数の二分木)  editors.ts  presets.ts    │
│ ui/ (自前ウィジェット・テーマ)  i18n.ts              │
└────────────────────────────────────────────────────┘
```

### 3.1 レイアウトモデル(M2 から変更なし)

- 二分木 `Split{dir:'row'|'col', ratio, a, b}` / `Area{id, editor, state, header?, headerSide?}`。座標は 0..1 に正規化。
- `header` は `top | bottom | hidden`、`headerSide` は隠したヘッダーを戻す側(`top | bottom`、省略時は `top`)。古い保存データに `headerSide` がなくてもそのまま読める。
- 操作は純関数: `splitArea` / `joinAreas` / `swapAreas` / `setEditor` / `resizeSplit` / `setHeader` / `revealHeader` / `flipHeader` / `cloneWithNewIds` / `singleAreaRoot`。
- 結合は幾何的に判定(辺を完全に共有する場合のみ)。Undo/Redo はワークスペース全体の JSON スナップショット(最大 100)。
- ワークスペースの移動・削除・複製も同じ履歴に載る(この 3 操作だけは選択中タブも一緒に戻す)。

### 3.2 HostAPI(Host 層。差し替えの境界)

`load / save / remove / list / dataPath / storageInfo / previewStorage / setStorage / pickFolder / openFolder / restart / listWindows / openWindow / setFullscreen / isFullscreen / onBeforeQuit / quit`

- `ElectronHost`: preload が `contextBridge` で公開し、IPC で main に渡す。
- `BrowserHost`: `vite` 単体のブラウザ実行用(localStorage)。UI 開発とテストで使う。
- 型定義は renderer と preload で共有する。Tauri 版の `lib.rs` の機能は `main/data.ts`・`windows.ts` に対応する。

### 3.3 コマンドとキーマップ(M2 から変更なし)

- 操作はすべてコマンドとして登録する(`screen.maximizeArea` など)。
- スコープは `global`、`editor:<エディタID>`、`tabs`(ワークスペースタブにフォーカスがある間だけ)。キー入力はカーソル下のエリアに働く(ホバーフォーカス)。優先順は「タブ → エディタ固有 → グローバル」。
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
| エリアヘッダー | ヘッダー右上の最大化ボタンの隣に「隠す」ボタン。上ヘッダーは ▴、下ヘッダーは ▾(折りたたみ先を向く)。隠しても側を覚えており、表示ボタンは戻る側の端(上/下)に出る(上ヘッダーは ▾、下ヘッダーは ▴)。表示すると元の側に戻り、フォーカスはエディタ選択へ。 |
| ワークスペースタブ | タブのドラッグ、Alt+←/→ で並べ替え。←/→ はフォーカス移動(roving tabindex、`role=tablist/tab`、`aria-selected`)。右クリック / Shift+F10 / ContextMenu で名前変更・複製・左/右へ移動・削除(最後の 1 つは無効、削除は確認)・新規。空のタブ帯の右クリックは新規のみ。 |

既定キー: Ctrl+Space / Ctrl+Shift+M(最大化)、Ctrl+Alt+Space(エリアフルスクリーン)、F11(ウィンドウ全画面)、Ctrl+Alt+H / J(ヘッダー表示/上下反転)、Shift+F1〜F4(エディタ切替)、Ctrl+Alt+N(別窓複製)、Ctrl+Shift+A(エリアメニュー)、Ctrl+Shift+S(レイアウトダイアログ)、Ctrl+PageUp/Down(ワークスペース)、Ctrl+Z / Ctrl+Shift+Z。タブにフォーカスがある間だけ、←/→(タブ間フォーカス)と Alt+←/→(タブ移動)、Shift+F10 / ContextMenu(タブメニュー)が `tabs` スコープで有効になる。

## 5. UI 品質基準(Blender の質感)

1. **自前部品**: OS ネイティブの `select` 等は使わない。ドロップダウン、メニュー、ボタン、トグル、数値フィールド、スライダー、リスト、タブを自前で作り、キーボード操作とフォーカス表示を統一する。
2. **密度**: 小さな文字(12〜13px 相当)、狭い余白、低い角丸、細い境界線。情報量を優先する。UI 文字サイズは設定で 10〜24px に変更でき、ヘッダーや行の高さが追従する。
3. **フォント**: Noto Sans JP などを同梱し、OS 差をなくす。等幅は別途同梱。
4. **テーマ**: すべての色・寸法を CSS 変数(デザイントークン)で定義。標準はダーク。将来テーマ切替・ユーザー上書き。
5. **性能**: ドラッグ中は 60fps。配置は `transform`/絶対配置で行い、レイアウト再計算とレンダラの書き換えを最小化。`ResizeObserver` で通知。
6. **入力**: IME 変換中にショートカットを発火させない。ホバーフォーカスとキーボードフォーカスの区別を明確にする。
7. **高 DPI**: 1px 線やアイコンが高 DPI でぼやけない。
8. **フィードバック**: モーダル操作は常にプレビューとステータス表示を出し、Esc でいつでも取消できる。

## 6. 永続化とマルチウィンドウ

保存先の優先順: ① 環境変数 `LAYOUTAPP_DATA` ② コマンドライン `--data-dir=<パス>` ③ `location.json` の `base` ④ ポータブル実行時の exe 隣の `data`(electron-builder の `PORTABLE_EXECUTABLE_DIR`)⑤ `app.getPath('userData')`。① と ② はプロセス全体の指定なので、カテゴリ別の `overrides` は無視する(ADR-0006)。

`location.json` は保存先より前に同期で読む固定の設定ファイルで、`userData`(ポータブルの `data` が書き込める場合はその中)に置く。壊れていても警告 1 回で既定に戻り、起動は止めない。型は `{ version: 1, base?, overrides? }`。

カテゴリは `layouts / presets / themes / keymap / settings / logs` で、既定は `<base>/<カテゴリ>`。設定 → 保存先でフォルダを変更でき、既存データの移動・コピーはコピー成功後に `location.json` を原子的に書き、移動を選んだ場合だけ元ファイルを消す。変更は次回起動から有効。

| ファイル | 内容 |
|---|---|
| `layouts/layout.main.json` | メインウィンドウのレイアウト |
| `layouts/layout.win-*.json` | 追加ウィンドウ(次回起動時に復元) |
| `presets/preset.<名前>.json` | 保存したプリセット |
| `themes/theme.<名前>.json` | ユーザーテーマ |
| `keymap/keymap.json` | ユーザーのキー上書き |
| `settings/settings.json` | アプリ共通設定(外観・エディタ設定)。v1 は `{ version, app, editors }` |
| `logs/log.*.json` | ログ(v0.2 以降で使用) |

- 書き込みは一時ファイル → rename。保存名は検証し、カテゴリのフォルダの外へ出さない。
- 別窓化は、複製した単一エリアのレイアウトを新しい窓用ファイルに書いて `BrowserWindow` を生成する。追加ウィンドウを単独で閉じるとそのレイアウトは破棄する。
- メインを閉じる = アプリ終了。`before-quit` で全ウィンドウに保存を要求し、完了を待って(上限 1.5 秒)終了する。

## 7. セキュリティ方針

- renderer: `contextIsolation: true` / `nodeIntegration: false` / `sandbox: true`、CSP を設定、外部ナビゲーションを禁止。
- preload は最小の API(HostAPI)のみ公開する。IPC の引数は main 側で必ず検証する。
- プラグインは当面「自分用」の信頼を前提にする。信頼しないプラグインを扱う場合は、別途サンドボックス(iframe/Worker + 権限)を設計する。

## 8. プラグイン設計(v0.2 の方針)

- 配置: `plugins/<id>/plugin.json` + エントリのモジュール。main が走査し、renderer が `import()` で読み込む(専用プロトコル経由)。
- マニフェスト: `id` / `name` / `version` / `apiVersion` / `main` / `editors[]`(ID・タイトル(ja/en)・ショートカット・キーマップ)/ `settings`(JSON スキーマ)。
- エディタは現在のビルトインと同じ `EditorDef` 形式で登録する。設定はスキーマから画面を自動生成し、エディタごとに保存する。
- 未登録のエディタ ID を含むレイアウトも壊さず、代替表示にする(実装済み)。

### 8.1 エディタの可視性とタイマー(v0.1.0 の API)

エディタは `EditorContext` 経由でだけタイマーを作る。`window.setInterval` などを直接呼ばないこと(隠れたエディタが動き続ける原因になる)。

- `ctx.isVisible(): boolean` — そのエリアが現在見えているか。最大化で隠れた、非アクティブワークスペース(未マウント)、サイズ 0、ウィンドウが非表示/最小化の場合は `false`。
- `ctx.timers.setInterval(fn, ms, options?)` / `setTimeout(fn, ms)` / `requestAnimationFrame(fn)` — 不透明な id を返す。`clear(id)` で停止。隠れている間はコールバックが止まり、表示時に再開する。
  - `setInterval` の `catchUp` は既定 `'once'`(再開時に表示更新のため 1 回だけ即時実行)。`'none'` で無効。
  - `setTimeout` は一時停止時の残り時間を保持する。エディタの破棄時に全タイマーが自動でクリアされる。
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

### 8.2 設定(T12)

設定は 1 つのダイアログ(`Ctrl+,` / 歯車ボタン)に集約する。左のカテゴリ一覧(一般・外観・キーマップ・保存先・設定を持つ各エディタ種別)と、右のスキーマ描画ペインで構成する。

- スキーマ: `SettingField`(`boolean | enum | string | number | font`、ja/en ラベル・説明、既定値、`options`/`min`/`max`/`step`)と `SettingSection`。`src/renderer/settings/schema.ts` の `defaultsOf` / `coerce` / `isModified` / `matches` は純粋関数で単体テストする。数値は範囲にクランプし、型違い・未知の enum は既定値へ戻す。検索は両言語のラベル・説明を対象にする。
- 保存: `settings/settings.json` の `{ version: 1, app, editors }`。アプリ設定は `app`、エディタ設定は `editors.<エディタID>`(エリア単位ではなく種別単位)。読み込み時にスキーマで検証し、壊れた JSON は `settings.bak` に退避して既定値で起動する。旧 `{ theme }` 形式は `app.theme` へ移行する。保存はデバウンスして 1 回にまとめ、既存の原子的書き込みを使う。
- 外観: テーマは `listThemeNames()`(ユーザーテーマ含む)から選択し、`loadTheme` で即時適用する(`Ctrl+Alt+T` と同じ経路)。フォントは `--font-ui` / `--font-mono` / `--font-size-ui` に即時反映する。フォント名は `; { } url(`・制御文字・改行・200 文字超を拒否する。
- エディタ: `EditorDef.settings?: SettingSection[]` を任意で宣言すると、その種別のカテゴリが増える。`EditorContext.settings.get(key)` / `onChange(listener)` を提供し、購読は `Screen` がエディタ破棄時に必ず解除する。内蔵の時計は 24 時間表示と秒表示に使う。
- 操作: カテゴリは矢印キー(roving tabindex)で移動、Tab はダイアログ内に閉じ込め、Esc で閉じて元のフォーカスへ戻す。変更は即時保存し、項目ごとのリセットとセクション単位のリセット(確認あり)を持つ。IME 変換中はショートカットを発火しない。最後のカテゴリはメモリ上で覚える。
- キーマップは読み取り専用(既定と `keymap.json` 上書きの解決結果、ファイルの場所、フォルダを開く)。編集 UI は将来の課題。保存先は T13 の画面をこのシェルへ移した。
- 複数ウィンドウ間の設定同期は未実装。各ウィンドウは自分の変更を即時反映し、他ウィンドウとはファイル上の last-writer-wins になる。

## 9. リポジトリ構成(案)

```
/ .github/workflows/ci.yml
  docs/ (DESIGN.md, adr/, requirements-*.md, blender-behavior.md)
  src/main/ src/preload/ src/renderer/ (layout/, ui/, editors/ ...)
  tests/ (unit/ e2e/)
  AGENT.md  README.md
```

## 10. Tauri 版(M2)からの移行

| M2 | Electron 版 |
|---|---|
| `src/layout/*`, `keymap.ts`, `commands.ts`, `screen.ts`, `store.ts`, `presets.ts`, `dialog.ts`, `topbar.ts` | そのまま `src/renderer/` へ(import 先のみ調整) |
| `host.ts`(TauriHost) | `ElectronHost` に置き換え(IPC)。BrowserHost は維持 |
| `src-tauri/src/lib.rs` | `src/main/{data,windows,ipc,app}.ts` |
| `capabilities/default.json` | 不要(代わりに IPC の入力検証と preload の最小公開) |
| jsdom スモークテスト | vitest(jsdom)で継続し、実アプリは Playwright E2E に移す |
| bat/PowerShell の環境構築 | 不要(Node のみ)。必要なら `README` の手順 |

## 11. ロードマップ

| 版 | 内容 |
|---|---|
| v0.1.0 | M2 相当を Electron へ移行 + 品質基準 + CI + E2E(`docs/requirements-v0.1.0.md`) |
| v0.2 | プラグインの読み込みとスキーマ駆動の設定画面、ワークスペースの削除/並べ替え、ツールバー/サイドバー領域 |
| v0.3 | キーマップ編集 UI、フォント/テーマ設定、Markdown/LaTeX エディタ |
| 以降 | タスク管理エディタ、AI 委任、Linux 版の配布 |

## 12. 未決事項

- UI フレームワーク(Svelte / Solid / React / 素の DOM)をエディタ側で採用するか(v0.2 で決める)。
- タスクデータの保存形式(JSON ファイル / SQLite)。
- Blender のアイコン等の素材を使うか(ライセンス確認後)。
- ライセンスの選択(Blender コードを写さないため自由)。
