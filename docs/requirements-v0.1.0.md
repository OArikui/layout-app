# v0.1.0 完了要件（released）

Electron への移行を含む最初のリリース。M1/M2 の機能を Electron 上で同等に動かし、品質基準を満たすこと。

**Status:** v0.1.0 released（tag `v0.1.0`; published with unsigned Windows portable + NSIS installer;
contents T01–T13 + hardening; see CHANGELOG `[0.1.0]` and the GitHub release）。本ファイルは v0.1.0
スコープの記録として残す。**v0.2.0 以降の変更は CHANGELOG `[0.2.0]` / `[Unreleased]` を参照。**
このタスク（T11）では **header と §6 のみ更新**し、§1–§5 の checkboxes は v0.1.0 時点の記録として
そのまま残す。追記では **§3 drag/transform 行**の checkbox + note のみ更新。§6 は「v0.1.0 対象外の
うち、その後実装されたもの」を分ける。

## 1. 必須機能(M1/M2 と同等)

- [x] 角ドラッグで分割/結合、Ctrl+角ドラッグで入れ替え、境界ドラッグでリサイズ(スナップ、最小 90px) — covered by `tests/e2e/layout-operations.spec.ts`.
- [x] 境界・ヘッダーの右クリックメニュー(縦/横分割・結合・入れ替えのモーダル操作) — covered by `tests/e2e/menus.spec.ts`.
- [x] エリア最大化、エリアフルスクリーン、ウィンドウフルスクリーン — covered by `tests/e2e/layout-operations.spec.ts`.
- [x] ヘッダーの非表示/上下反転 — covered by `tests/e2e/workspace-ui.spec.ts`.
- [x] エディタ切替ショートカット、エディタ別キーマップ、`keymap.json` による上書き — covered by `tests/e2e/keymap.spec.ts`.
- [x] エリアの別ウィンドウ複製、追加ウィンドウの復元 — covered by `tests/e2e/windows.spec.ts`.
- [x] ワークスペース(タブ)、Undo/Redo、レイアウトのプリセット保存/読込 — covered by `tests/e2e/workspace-core.spec.ts`, `tests/e2e/workspace-ui.spec.ts`.
- [x] 日本語 / English の切替 — covered by `tests/e2e/workspace-core.spec.ts`.

## 2. 基盤

- [ ] Electron(main / preload / renderer)。renderer は `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、CSP 設定済み
- [ ] `HostAPI` を preload の `contextBridge` で提供(型は共有)
- [ ] データ保存先: `LAYOUTAPP_DATA` > ポータブル実行時の exe 隣 `data` > userData
- [ ] 保存は一時ファイル → rename。保存名の検証あり
- [ ] メイン終了時に全ウィンドウが保存してから終了する

## 3. 品質基準(Blender の質感)

- [x] OS ネイティブ部品(`select` 等)を使わず、自前のドロップダウン等を使う — covered by `tests/e2e/quality.spec.ts`, `tests/e2e/widgets.spec.ts`.
- [x] **Drag holds 60fps (p95 frame <= 20 ms); positioning may use left/top or transform**（ドラッグ中は
  60fps、p95 frame <= 20 ms。位置は `left/top` / `transform`、レイアウト再計算を最小化） — covered by
  `tests/unit/drag-perf.test.ts`, `tests/e2e/perf.spec.ts`, `tests/e2e/drag-frames.spec.ts`.
  **Decision recorded in [ADR-0007](adr/0007-drag-positioning.md).** Current renderer uses
  `left/top`; P1 CI scenario (a)/(b) median p95 **15.7 ms**; max across 3 runs <= 50 ms; scenario
  (c) at UI font size 24 median p95 **15.7 ms**; condition `median p95 <= 16.7 ms` met with margin;
  **keep `left/top`.**
- [x] フォントを同梱(Noto Sans JP など)し、OS による差をなくす — covered by `tests/unit/fonts.test.ts`, `tests/e2e/smoke.spec.ts`.
- [x] テーマは CSS 変数で定義し、ダークテーマを標準にする — covered by `tests/e2e/quality.spec.ts`, `tests/unit/no-hardcoded-colors.test.ts`.
- [x] 日本語入力(IME 変換中)にショートカットが誤爆しない — covered by `tests/e2e/quality.spec.ts`, `tests/unit/ui/text-field.test.ts`, `tests/unit/ui/dialog.test.ts`.
- [ ] 高 DPI で表示がぼやけない — automated DPR=2 CSS-pixel checks in `tests/e2e/quality.spec.ts`; pixel-for-pixel blur check remains manual (see `docs/e2e-coverage.md`).

## 4. テスト

- [x] ロジックのテスト(vitest): 既存 16 件 + 追加分が通る — `npm test`; see `docs/e2e-coverage.md`.
- [x] E2E(Playwright + Electron): 分割・結合・入れ替え・リサイズ・メニュー・ヘッダー・フルスクリーン・別窓・保存/復元・キー操作 — `npx playwright test`; `docs/e2e-coverage.md`.
- [x] `tsc --noEmit` と lint が通る — `npm run typecheck`, `npm run lint`.

## 5. ビルドと配布

- [ ] CI(GitHub Actions)で Windows / Linux をビルド。Windows はポータブル exe、Linux は AppImage
- [ ] Linux 版は起動と基本操作の E2E が通ればよい(v0.1.0 では動作保証のみ)
- [ ] `README.md`(開発手順)、`AGENT.md`(opencode 向けの規約)、`docs/` が揃っている

## 6. 対象外（v0.1.0 時点）→ v0.2.0 実装済み / 今後

v0.1.0 時点では対象外だったもののうち、**v0.2.0 で実装済み**（v0.1.0 scope は変えず、後続で追加）:

- **ワークスペースの削除 / 並べ替え** — UI-1。加えて名前変更・複製・左右移動・新規・確認つき削除、
  ドラッグ / Alt+←→ / メニューによる並べ替え、選択中タブの復元、1 undo step。最後の 1 つは削除不可。
- **設定画面** — T12 + T13 + v0.2.0。schema-driven **Settings**（`Ctrl+,` / 歯車）、
  General（言語）、Appearance、Keymap（読み取り専用 + `keymap.json` 上書き確認）、Storage（保存先）、
  エディタ別設定。v0.1.0 の storage dialog は T12 shell へ移行。設定は即時保存、per-field /
  per-section reset、検索、IME。（プラグイン設定の**読み込み**はまだ未実装; `EditorDef.settings` hook。）
- **フォント設定** — T12。UI font family、UI font size（10–24 px; header / row 高さ追従）、monospace
  font。既定 + user choice。同梱 Inter / Noto Sans JP / JetBrains Mono（S1 WOFF2 + licenses）。
  OS font enumeration は未実装。

v0.1.0 対象外のまま（v0.2.0 でも未実装; 今後）:

- **プラグインの読み込み**（manifest / sandbox / per-plugin settings namespacing; 現状は
  `EditorDef` + `EditorDef.settings` hook）。設定画面自体は上記 v0.2.0 で実装。
- **ツールバー / サイドバー領域**。
- **キーマップ編集 UI**（現状 read-only + `keymap.json` 手動上書き）。
- **Markdown / LaTeX エディタ**。
- **タスク管理エディタ**。
- **AI 委任**。
- **Linux 版の配布**（T14; v0.2.0 では Windows 10/11 のみ）。
