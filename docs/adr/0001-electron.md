# ADR-0001: デスクトップ基盤に Electron を採用する

- 状態: 採用
- 日付: 2026-11-29
- 置き換え対象: 初期方針「Tauri 2 + GNU ツールチェーン」

## 背景

- 目的はタスク管理・AI 委任を最初の用途とした、Blender 風に分割/結合できる多窓レイアウトのアプリ。将来は Markdown / LaTeX、プラグインによる窓の追加に対応する。
- 現在は Windows 版のみ。将来の Linux 版が大変にならないこと、成果物の品質を優先することが条件。
- 開発は利用者の PC にリポジトリを置き、GitHub へ push しながら進める。実装は主に opencode CLI、Claude は設計・評価(小規模は実装も可)。
- Tauri(GNU)で M1/M2 を試作したところ、次の問題があった: ① GNU ツールチェーン特有の制約(cdylib のエクスポート数超過、`windows` クレートのコンパイル時メモリ不足)、② Rust と TypeScript の二言語構成、③ Linux では WebKitGTK が描画エンジンになり、Windows(WebView2)と挙動差が出る。

## 検討した選択肢

| 選択肢 | 評価 |
|---|---|
| **Electron** | Windows/Linux で同一の Chromium。TS のみで完結。Playwright で実アプリを自動操作できる。配布サイズは大きい(約 100〜150MB)。 |
| Tauri(MSVC) | 軽い。Linux の WebKitGTK 差が残る。E2E テストが重い。 |
| Qt(C++/PySide) | ネイティブ品質は高い。Markdown/LaTeX 表示は結局 Chromium 系(QtWebEngine)に頼る。プラグインと開発速度で不利。 |
| Dear ImGui / egui 等 | ドッキングは強いが、日本語入力・長文編集・Markdown/LaTeX が弱い。 |
| Blender のアドオン/改造 | 新しい種類のエディタを Python から追加できない(私の理解)。改造は規模が大きく GPL。用途(テキスト中心)と不一致。→ ADR-0002 |

## 決定

Electron + TypeScript(Vite)を採用する。レイアウトエンジン(`layout/`)、コマンド、キーマップ、画面操作は M2 の実装をそのまま使い、置き換えるのは Host 層(`host.ts` と Rust の `lib.rs`)のみ。

## 結果

- 良い点: 環境は Node のみ(Rust/MinGW 不要)。Linux 版はビルド対象を増やすだけ。Playwright による E2E で品質を自動検証できる。plugin はメインプロセスから Node でフォルダを走査して読み込める。
- 悪い点: 配布サイズとメモリ使用量が大きい。メインプロセスの権限が強いので、レンダラは `contextIsolation: true` / `nodeIntegration: false` / `sandbox: true` を守り、公開 API は preload の最小限に絞る。
- 見直し条件: 配布サイズやメモリが実用上の問題になった場合は、Host 層の差し替えで Tauri へ戻せる(HostAPI 抽象を維持する)。
