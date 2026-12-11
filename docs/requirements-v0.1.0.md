# v0.1.0 完了要件

Electron への移行を含む最初のリリース。M1/M2 の機能を Electron 上で同等に動かし、品質基準を満たすこと。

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
- [x] ドラッグ中は 60fps を維持(`transform` で配置、レイアウト再計算を最小化) — covered by `tests/unit/drag-perf.test.ts`, `tests/e2e/perf.spec.ts`; current `left/top` / requirement `transform` discrepancy is noted in `docs/e2e-coverage.md`.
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

## 6. 対象外(v0.2 以降)

プラグインの読み込みと設定画面、ワークスペースの削除/並べ替え、ツールバー/サイドバー領域、キーマップ編集 UI、フォント設定 UI、Markdown/LaTeX エディタ、タスク管理エディタ、AI 委任。
