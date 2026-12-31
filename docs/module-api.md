# モジュール API v1（M3b-2）

モジュールパックのコードが使える API。型定義は
[`module-api.d.ts`](module-api.d.ts)。マニフェスト形式は
[ADR-0010](adr/0010-modulepacks.md) と `docs/schema/modulepack.schema.json` を参照。

## 実行条件と隔離

- パックは **valid + 有効 + 実行同意済み**（宣言権限 ⊆ 付与権限、同意した
  バージョンとマニフェストのバージョンが一致）のときだけ実行される。
  同意していないパックは宣言のみのプレースホルダ表示になる。
- 各モジュールインスタンスはエリアごとに 1 つの iframe で動く。
  `sandbox="allow-scripts"` のみ（`allow-same-origin` なし＝不透明オリジン）。
  ホスト DOM・preload（`window.layoutHost`）・Node・`localStorage` には
  到達できない。外部通信は CSP（`connect-src 'none'`）で禁止。
- 配信は `lmpack://<packId>/` の専用プロトコル。宣言ファイル
  （`modules[].entry` と `assets`）だけが配信され、アセット URL には
  起動ごとのパック別トークンが付く。他パックのファイルは読めない。
- ファイル/ネットワーク API は無い（M3c 候補）。モジュール専用ストレージも
  まだ無い。永続化できるのはマニフェストで宣言した設定値だけ。
- **即時停止（M3c-1）**: 実行の許可が取り消されたり、パックが無効化・
  アンインストール・置換されたりすると、実行中のモジュールは全ウィンドウで
  直ちに停止され（iframe 破棄、`lmpack://` 配信も 404）、エリアには再起動を
  促すプレースホルダが表示される。許可・有効化・新規インポートは従来どおり
  次回起動で反映される。`deactivate()` はこの場合も最善努力であり保証されない。

## エントリ契約

エントリ（`.js` / `.mjs`）は `activate(api)` を export する。`deactivate()`
は任意で、呼ばれるのは最善努力（ベストエフォート）であり保証されない:
破棄時は `lifecycle.dispose` 送信直後にポートを閉じて iframe を削除する
ため、実行されないことがある。後始末を `deactivate()` に依存しないこと。宣言済みの `.js` / `.mjs` アセットへの相対 import が使える
（バンドルは任意）。

```js
export async function activate(api) {
  api.root.textContent = 'hello';
  await api.commands.register('toggle', () => {
    api.root.classList.toggle('on');
  });
  const values = await api.settings.get();
  api.settings.onChange((next) => render(next));
}

export function deactivate() {
  // エリアが閉じるときに呼ばれる（ベストエフォート）
}
```

`api` の中身:

| 項目 | 内容 |
| --- | --- |
| `api.packId` / `api.moduleId` | 自分の ID |
| `api.lang` | `'ja'` / `'en'`（変更は `api.onLangChange`） |
| `api.root` | 描画先の要素（`#lm-root`）。iframe 内は自由描画 |
| `api.theme` | テーマトークン（下記）。変更は `api.onThemeChange` |
| `api.assetUrl(path)` | 宣言アセットの URL を作る。`lmpack://` URL を直書きしない |
| `api.commands.register(id, handler)` | コマンド登録（権限 `commands`）。Promise |
| `api.commands.unregister(id)` | コマンド登録解除（権限 `commands`）。Promise |
| `api.settings.get()` | 自モジュールの設定値（読取専用、権限 `settings`）。Promise |
| `api.settings.onChange(fn)` | 設定変更通知。解除関数を返す |
| `api.log.debug/info/warn/error(msg)` | ホストのコンソールへ（権限不要、1024 文字まで） |
| `api.onVisibilityChange(fn)` | エリアの表示/非表示 |
| `api.onDispose(fn)` | 破棄直前通知 |

## コマンドとキーマップ

- マニフェストの `keymap[]`（`{ key, command }`）は、モジュールが
  `api.commands.register(command, handler)` したときにだけ発火する。
  未登録のままキーが押されても何も起きない（ホスト側に警告ログ）。
- 既存のグローバル束縛と衝突するキーは、そのキーだけ無効化され、
  設定 > モジュールパックの診断に表示される。
- ユーザーの `keymap.json` 上書きが最優先。
- iframe にフォーカスがある間も、モジュールが処理しなかったキー
  （`preventDefault` していないキー）はホストへ転送される。IME 変換中と
  テキスト入力中の通常キーは転送されない。

## テーマ

ホストのテーマトークンが CSS カスタムプロパティ `--lm-*` として iframe に
注入され、テーマ変更で更新される: `--lm-bg`, `--lm-surface`, `--lm-header`,
`--lm-border`, `--lm-text`, `--lm-text-dim`, `--lm-highlight`, `--lm-active`,
`--lm-danger`, `--lm-warning`, `--lm-success`, `--lm-font-ui`,
`--lm-font-mono`, `--lm-font-size`, `--lm-radius`。
同じ値が `api.theme`（キー名は `--lm-` を除いたもの）でも読める。

## ブリッジプロトコル v1（参考）

ホストと iframe は MessageChannel のポートで
`{ v: 1, id, kind: 'request' | 'response' | 'event', method, params?, result?, error? }`
をやり取りする。通常は SDK（`api`）経由で使うため直接触る必要はない。

- iframe → host requests: `commands.register`, `commands.unregister`
  （権限 `commands`）、`settings.get`（権限 `settings`）、`log.write`
- host → iframe events: `command.invoke`, `settings.changed`,
  `lifecycle.visible`, `lifecycle.dispose`, `theme.changed`, `lang.changed`
- エラーコード: `bad-request`, `unknown-method`, `invalid-params`,
  `permission-denied`, `rate-limited`, `timeout`, `disposed`, `internal`
- 制限: 200 メッセージ/秒を超えると `rate-limited`、継続的な洪水で切断。
  リクエストのタイムアウトは 10 秒。ホストは 5 秒ごとに ping し、
  15 秒応答が無いモジュールは「応答していません」表示になる
  （再読み込み / パック無効化を選べる）。

## 注意

- `activate` が例外を投げると、エリアに起動失敗が表示される。
- 無限ループ等で固まったモジュールは watchdog で検出されるが、同じ
  プロセスで動いている場合はホストも固まり得る（隔離の実測は
  `docs/open-questions.md` 参照）。
- 設定値は読取専用。モジュールから設定を書き換える API は無い。
