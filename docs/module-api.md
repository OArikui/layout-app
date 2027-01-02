# モジュール API v1（M3b-2、ストレージ M3c-2、ネットワーク M3c-3/M3c-4、ファイル M3c-5、シークレット M4a、モジュール別権限 M4b、フォルダ M4c、モジュール単位許可 D6）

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
- ファイルは権限 `files` のユーザーが選んだファイルのみ、フォルダは
  権限 `folders` のユーザーが選んだフォルダ内の一覧表示とテキスト
  読み取りのみ（下記。絶対パスはパックに渡らない）。ネットワークは権限 `network` の宣言・同意した
  ホストへの main 経由 fetch のみ（下記）。
  iframe 自身の外部通信は引き続き CSP で禁止。
  永続化はマニフェストで宣言した設定値と、権限 `storage` の
  モジュール専用ストレージ（下記）。
- **即時停止（M3c-1）**: 実行の許可が取り消されたり、パックが無効化・
  アンインストール・置換されたりすると、実行中のモジュールは全ウィンドウで
  直ちに停止され（iframe 破棄、`lmpack://` 配信も 404）、エリアには再起動を
  促すプレースホルダが表示される。許可・有効化・新規インポートは従来どおり
  次回起動で反映される。`deactivate()` はこの場合も最善努力であり保証されない。

## モジュール単位の権限（M4b、縮小のみ）

同意と付与はパック単位のまま、各モジュールは自分の権限を狭められる。
`modules[].permissions` にパックの `permissions` の部分集合を書くと、
そのモジュールは書いた権限だけを使える。省略したモジュールはパックの
全権限を継承し、`[]` は何も使えない。部分集合でない宣言はマニフェスト
不正になる。ネットワーク／シークレットのホスト範囲はパック単位のまま
で、モジュール単位のホスト指定は無い。

```json
{
  "permissions": ["network", "secrets", "storage"],
  "modules": [
    { "id": "panel", "title": { "ja": "全面", "en": "Full" }, "entry": "modules/panel.js" },
    { "id": "quiet", "title": { "ja": "制限", "en": "Quiet" }, "entry": "modules/quiet.js",
      "permissions": ["storage"] }
  ]
}
```

- 実効権限は「（モジュール宣言 ?? パック宣言）∩ パック付与 ∩
  ユーザーのモジュール単位上限（下記 D6、未設定ならパック付与）」。
  宣言していない権限の API は `permission-denied` になる（ブリッジと
  main の両方で判定する。`auth` 付き fetch と `secrets.has` は
  モジュールが `secrets` を宣言していることも必要）。
- 縮小のみなので、モジュール宣言の変更に再同意は不要。設定画面の
  パック詳細と同意ダイアログに「モジュール × 権限」表が表示される。
  `permissions` を省略したモジュールはパックの全権限を継承し、表の
  脚注でその旨が警告表示される（D7 確定: 省略＝全権限継承＋警告）。
- 全モジュールが縮小宣言をしていて、どのモジュールも使わないパック
  権限があると、過剰宣言として診断警告が出る（同意範囲には含まれる）。

## モジュール単位の許可上限（D6）と本体コンフィグ

同意・許可はモジュール単位で狭められる（2027-01-02 つぐみ判断で D6
変更）。パック単位の実行同意はそのままに、ユーザーはモジュールごとに
「そのモジュールに許可する権限の上限」を設定できる。上限の無い
モジュールはパック許可の範囲で従来どおり動き（省略＝全権限継承、D7）、
上限 `[]` のモジュールは権限なしで実行だけできる。上限の設定・解除に
再同意は不要で、パックの同意表示（許可済み／許可が必要）も変わらない。
上限は再同意・置換インポートでも保持され、新しいパック許可に合わせて
切り詰められる（空になってもエントリは残り、継承には戻らない）。

上限は本体コンフィグ `<data>/modulepacks/modulepack.grants.json`
（grants v2）に保存され、手編集できる。形式:

```json
{
  "version": 2,
  "grants": {
    "acme.tools": {
      "permissions": ["commands", "storage", "network"],
      "hosts": ["api.example.com"],
      "modules": {
        "panel": ["storage"],
        "quiet": []
      },
      "version": "1.0.0",
      "grantedAt": "2027-01-02T00:00:00.000Z"
    }
  }
}
```

- `permissions` はパック単位で付与済みの権限、`hosts` は `network`
  付与時のみ、`secrets` は `secrets` 付与時のみ（宣言 `{id, hosts}` の
  一覧。値は入らない）。`version` は同意したパックのバージョンで、
  マニフェストと一致しないと同意が必要な状態に戻る。
- `modules` は任意。キー＝モジュール ID、値＝そのモジュールの上限で、
  `permissions` の部分集合でなければならない（超える指定は切り捨て
  ではなく不正として扱う。保存内容が要求と食い違うと、古い画面や
  手編集ミスを隠してしまうため）。上限が無いモジュールはキー自体を
  書かない。`modules: {}` は不正（フィールドごと省略する）。
  存在しないモジュール ID のエントリは保持されるが、そのモジュールが
  現れるまで何にも効かない。
- v1 ファイル（`modules` なし）は読み込み時に v2 へ移行し、次回の
  書き込みで v2 として保存される。v1 に `modules` を書くと不正。
- 検証は厳格で、不正なエントリが 1 つでもあるとファイル全体が壊れた
  ものとして扱われる: 全パックが同意必要な状態になり、元の内容は
  `modulepack.grants.bak.json` に退避され、警告が 1 件出る。部分的な
  同意は保持されない。信頼できない出所の grants ファイルを貼り付ける
  ことは同意そのものの付与になるのでしないこと。
- 手編集は次回の一覧取得（設定画面の再読み込み等）と再起動で反映
  される。main の権限判定はレジストリのスナップショットと現在の
  上限（grants キャッシュ）の積集合で行うため、上限を狭める変更は
  再スナップショット（ライブ再調整）が失敗・未実行でも即時に効き、
  古い広い権限で動き続けることはない。逆に上限を広げる変更は
  再スナップショットか再起動まで効かない。
- **ダウングレード不可**: grants v2 が書き込まれた後に v0.4.0 へ
  戻すと、v0.4.0 は v2 を読めず全パックの同意がリセットされる
  （再同意が必要）。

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
| `api.storage.get(key)` | 専用ストレージから読む（権限 `storage`）。Promise。無ければ `null` |
| `api.storage.set(key, value)` | 専用ストレージへ書く（権限 `storage`）。Promise |
| `api.storage.remove(key)` | キーを削除（権限 `storage`）。Promise |
| `api.storage.keys()` | 自モジュールのキー一覧（権限 `storage`）。Promise |
| `api.network.fetch(url, init?)` | 同意済みホストへの HTTPS（権限 `network`）。Promise |
| `api.files.open(options?)` | ユーザーが選んだファイルを開く（権限 `files`）。Promise |
| `api.files.save(options?)` | ユーザーが選んだ保存先を確保する（権限 `files`）。Promise |
| `api.files.readText(handle)` | 開いたファイルを読む（権限 `files`）。Promise |
| `api.files.writeText(handle, text)` | 保存先へ書く（権限 `files`）。Promise |
| `api.files.release(handle)` | ハンドルを失効させる（権限 `files`）。Promise |
| `api.folders.open()` | ユーザーが選んだフォルダを開く（権限 `folders`）。Promise |
| `api.folders.list(handle, options?)` | フォルダ内を 1 階層一覧する（権限 `folders`）。Promise |
| `api.folders.readText(handle, path)` | フォルダ内のテキストを読む（権限 `folders`）。Promise |
| `api.folders.release(handle)` | ハンドルを失効させる（権限 `folders`）。Promise |
| `api.log.debug/info/warn/error(msg)` | ホストのコンソールへ（権限不要、1024 文字まで） |
| `api.onVisibilityChange(fn)` | エリアの表示/非表示 |
| `api.onDispose(fn)` | 破棄直前通知 |

## 専用ストレージ（M3c-2、権限 `storage`）

マニフェストの `permissions` に `storage` を宣言し、実行同意で付与された
パックだけが使える。名前空間はモジュールごと（同じパックの他モジュールの
キーは見えない）。値は JSON として扱える範囲（`null` / 真偽値 / 有限の
数値 / 文字列 / 配列 / プレーンオブジェクト）。

- キー: 128 文字まで。英字で始まり、英数字と `.` `_` `-` のみ。
- 上限: 1 値 256 KiB（JSON シリアライズ後）、1 モジュール 512 キー、
  1 パック合計 5 MiB（値のシリアライズバイト合計）。超過は
  `quota-exceeded` で拒否され、既存データは壊れない。
- 書き込みは write-through: `set` / `remove` の Promise は原子的な
  保存（temp + rename）が終わってから解決するので、解決した書き込みが
  クラッシュで消えるデバウンス窓は無い。保存に失敗したら
  `write-failed` で拒否され、メモリ側の変更も巻き戻る。
- 書き込み予算: 1 回の書き込みでパックのファイル全体を書き換える
  ため、パック毎に直近 1 分で 600 回・32 MiB まで（1 回分は値の
  バイト数と書き換え後のパック合計バイトの大きい方で数える）。
  超過は `rate-limited` で即時拒否され、キューで待たされない。
  権限・上限・不正パラメータで書き込み前に拒否された操作と、
  存在しないキーの `remove` は予算を消費しない。読み取りは対象外。
- データは置換・無効化・許可取り消しでは保持される。アンインストールと
  設定画面の「データを削除」で消える。取り消し・無効化の直後から
  読み書きは `permission-denied` になる（main が現在の付与権限で判定）。
- 既存の同意に `storage` が無いパックが新しく宣言した場合は再同意が
  必要（宣言 ⊆ 付与でなければ実行されない）。

## ネットワーク（M3c-3 宣言・同意、M3c-4 fetch、権限 `network`）

マニフェストの `permissions` に `network` を宣言する場合は
`network: { hosts: [...] }` が必須（宣言しない場合は書けない）。
hosts は 1〜8 件の完全一致ホスト名（小文字 ASCII、ドット必須。
ワイルドカード・ポート・スキーム・パス・IP リテラル・`localhost`・
`.local` / `.localhost` / `.internal` は不可、大文字はエラー）。

- 実行同意の際、許可ホスト一覧が確認ダイアログに表示され、同意した
  ホストが grant に記録される。マニフェストのホストを後から増やすと
  再同意が必要になる（減らす場合は不要）。
- 同意確認ダイアログに表示された内容（バージョン・権限・ホスト）と
  確認時点のマニフェストが食い違う場合、同意は記録されず
  「パックの内容が変わりました」と表示して一覧が再読込される。

### `api.network.fetch(url, init?)`

iframe は直接通信できない（CSP `connect-src 'none'`）。fetch は main が
代行し、判定はマニフェストではなく **grant に記録されたホスト**で行う。

```js
const res = await api.network.fetch('https://api.example.com/v1/items', {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ q: 'x' }),
  timeoutMs: 10000,
});
if (res.ok) render(res.json());
```

- `init`: `method`（`GET`/`HEAD`/`POST`/`PUT`/`PATCH`/`DELETE`、既定
  `GET`）、`headers`（最大 32 件、名前 64 文字・値 1024 文字まで。
  `Host`/`Cookie`/`Origin`/`Referer`/`Content-Length`/
  `Transfer-Encoding`/`Upgrade`/`Connection`/`Proxy-*`/`Sec-*`/
  `Accept-Encoding`/`User-Agent` は指定不可）、`body`（文字列のみ最大
  1 MiB、`GET`/`HEAD` には不可）、`timeoutMs`（1000〜60000、既定 30000、
  リダイレクト含む全体）。
- URL は https のみ（ポートは無しまたは 443）、userinfo・フラグメント
  不可、ホストは小文字 ASCII で grant ホストと完全一致（サブドメイン
  不可）。直接接続では main が DNS を解決し、解決先が全て公開アドレスで
  ない場合は拒否する。接続は検査済み IP に固定され、証明書検証は
  ホスト名で行う。IP リテラルホストは宣言・許可できず、非公開アドレスの
  リテラルは経路によらず `host-not-allowed` で拒否する。
- プロキシ/CA（v0.5.0）: 設定 `network.proxy`（Settings > ネットワーク、
  settings.json の `network.proxy`）は既定 `system` で、OS/Chromium の
  プロキシ設定（PAC 含む）をホップ毎に解決する。`off` は常に直接接続、
  `http://host:port` / `https://host:port` の明示指定も可（URL 内の
  認証情報は不可。プロキシ認証と SOCKS は未対応で、その場合は直接接続
  に落とさず `network-error` で失敗する。不正な設定値も同様）。
  プロキシ経由は HTTP CONNECT トンネルで、TLS はオリジンまで端到端
  （SNI・証明書検証はホスト名のまま）。
  ただし名前解決と最終接続先 IP の選択はプロキシ側になるため、
  直接接続の「検査済み IP への固定」は最終ホップでは効かない。
  名前ホストでは main 側のローカル DNS を引かない（偽 IP 型プロキシが
  ローカルに非公開のプレースホルダを返す環境や、プロキシ側でしか
  解決できない split DNS でも通すため）。そのためプロキシが許可ホスト名を
  非公開アドレスに解決しても main は検出できない。効くのは許可ホストとの
  完全一致（ホップ毎）とホスト名での証明書検証。証明書検証は
  設定 `network.ca` 既定 `system` で、OS 証明書ストア（社内 CA を含む）
  と同梱ルートの和集合を使う。`bundled` は同梱ルートのみ。OS ストア
  への CA 追加は再起動後に反映される。
  **注意**: 社内 CA を信頼する設定（`system`）では、その
  CA で証明書を発行できる傍受プロキシが TLS を終端して通信内容を
  読み取り・改変できる。`auth` 注入されたシークレットも含まれる。
  傍受を許容できない場合は `network.ca` を `bundled` にすること
  （社内 CA でしか検証できないホストには接続できなくなる）。
- リダイレクトは最大 5 回、各ホップで再検証する。ホストが変わると
  `Authorization` は落とされる。Cookie は送受信・保存しない。
  キャッシュも無い。`Accept-Encoding: identity` と固定 User-Agent
  `LayoutApp-ModulePack/<version> (<packId>)` が送られる。
- 応答: `{ status, ok, statusText, headers, body, url, json() }`。
  `headers` は小文字名で `set-cookie` を含まない。`body` は UTF-8
  テキスト最大 2 MiB（超過は打ち切ってエラー）。`url` は最終 URL。
  `json()` は `body` を parse する（失敗時は例外）。
- 制限: パック毎同時 4、全体同時 16、パック毎 60 回/分。超過は
  `rate-limited`。許可取り消し・無効化・アンインストール・置換で
  進行中リクエストは中断され `disposed` になる。
- エラー（`error.code`）: `host-not-allowed`（未許可ホスト・非公開
  アドレス・不許可リダイレクト）、`secret-unavailable`（下記 `auth` の
  シークレット未設定・復号不可・OS 暗号化利用不可）、`network-error`
  （DNS/TLS/接続・応答過大・リダイレクト過多）、`timeout`、
  `permission-denied`、`rate-limited`、`invalid-params`、`disposed`。
- API キーを `storage` に置くと平文になる。宣言ホスト向けのキーは
  下記の `secrets` の `auth` 注入を使うこと（パック自身は値を読めない）。

## シークレット（M4a-1 保管、M4a-2 注入、権限 `secrets`）

API キーを `storage` に置くと平文で保存される。`secrets` 権限は、
キーを OS 保護（Electron `safeStorage`、Windows では DPAPI）で暗号化して
main が保管し、`network.fetch` の送信時に main がヘッダへ注入するための
宣言・同意・設定 UI である。**パックは平文を読めない**。値の入力は
設定画面のみで、パック向け API は有無確認 `api.secrets.has(id)` と
注入指定 `auth` だけである。

マニフェストに `network` と `secrets` の両権限を宣言し、`secrets` 配列
（1〜8 件）を書く。各要素は `id`（`/^[a-z][a-z0-9_-]{0,31}$/`、一意）、
`label`（ja/en）、`hosts`（1〜8 件、宣言済み `network.hosts` の
サブセット）:

```json
{
  "permissions": ["network", "secrets"],
  "network": { "hosts": ["api.example.com"] },
  "secrets": [
    { "id": "api_key", "label": { "ja": "APIキー", "en": "API key" },
      "hosts": ["api.example.com"] }
  ]
}
```

- 実行同意の際、各シークレット名と送信先ホストが確認ダイアログに表示
  され、同意した内容が grant に記録される。シークレットの追加・送信先
  ホストの拡大は再同意が必要。
- ユーザーは設定画面のパック詳細「シークレット」欄で値を入力・削除する。
  状態（未設定/設定済み）だけが表示され、値は再表示されない。保存済み
  エントリが復号できない・不正な場合は削除され、「壊れていたため削除
  しました（未設定）」と表示される。値は
  1〜4096 文字の印字可能な ASCII 文字のみ（前後の空白不可）。ヘッダー
  として送れない値は保存時点で拒否される。
- 同意の取り消し・アンインストール・データ削除で保存済みシークレットは
  削除される。置換で宣言から消えた、または送信先が縮小したシークレット
  も削除される。
- 平文相当の保存しかできない環境（Linux の `basic_text` / `unknown`
  バックエンド）では、設定画面に抽象的なリスク警告を表示したうえで
  保存を許可する（D5）。暗号化自体が利用できない環境では保存できず、
  設定画面に理由が表示される。
- OS 保護が効く環境では保護は Windows ユーザーアカウント単位。同じ
  アカウントで動く他のプログラムからは取り出せる場合がある。
- Basic 認証と、クエリ/ボディへの注入は非対応（注入はヘッダーのみ）。

### `api.secrets.has(id)` と `network.fetch` の `auth` 注入（M4a-2）

```js
if (await api.secrets.has('api_key')) {
  const res = await api.network.fetch('https://api.example.com/v1/items', {
    auth: { secret: 'api_key', header: 'Authorization', prefix: 'Bearer ' },
  });
}
```

- `api.secrets.has(id)` → `boolean`。`secrets` 権限が必須で（モジュール
  宣言でも必要、M4b）、宣言済み id のみ（未宣言は `invalid-params`）。
  使える値が保存され暗号化が使えるときだけ `true`。未設定・壊れた
  エントリ（削除される）・暗号化利用不可は区別されず、どちらも
  `false`。値を返すメソッドは無い。
  パック毎 120 回/分のレート制限があり、超過は `rate-limited`。
- `auth`: `{ secret, header, prefix? }` の厳密な形のみ。`secret` は
  宣言済み id、`header` は通常ヘッダと同じ名前規則（`Host`/`Cookie`/
  `Content-Length`/`Proxy-*`/`Sec-*`/`User-Agent` 等は不可）、
  `prefix` は印字可能 ASCII 32 文字まで（例 `Bearer `）。`headers` に
  同名（大文字小文字無視）があると `invalid-params`。`auth` には
  `network` と `secrets` の両権限が必要。
- 注入は main が送信直前に復号して `header: prefix + 値` を付ける。
  送信先ホストがそのシークレットの「同意済みホスト ∩ 宣言ホスト」に
  ある場合のみで、初回ホップが範囲外なら `host-not-allowed`。
  リダイレクト先が範囲外のホップにはヘッダを付けずに送り（リダイレクト
  自体は通常ルールで判定）、範囲内に戻れば再び付ける。
- 未設定・復号不可・OS 暗号化利用不可は `secret-unavailable`。
  値はログ・エラー・応答に出ない。
- 脅威モデル: 注入専用でも値は絶対に取得不能ではない。宣言ホストが
  リクエストヘッダを反映する応答を返せば、パックは応答経由で値を
  受け取れるし、ホスト運営者がパック作者と同一人物なら自分の
  サーバへの注入で値を回収できる。信頼境界は同意ダイアログに表示
  されるホストであり、その運営者を信頼して同意することになる。
- `timeoutMs` は DNS・復号待ち（共有キュー）・送信・リダイレクト全体に
  かかる。

## ファイル（M3c-5、権限 `files`）

マニフェストの `permissions` に `files` を宣言し、実行同意で付与された
パックだけが使える。**パックはパスを指定できない**。ファイル選択は常に
main のネイティブダイアログで、返るのは不透明なハンドルとファイル名
（basename）だけ。ハンドルは読み取り用／書き込み用のどちらか一方で、
この起動の間だけ有効（永続化されない）。1 パック最大 32 件で、超えると
最も古く使ったものが失効する。他パック・他モジュールのハンドルは
`invalid-handle`。

```js
const opened = await api.files.open({
  accept: [{ description: 'テキスト', extensions: ['txt', 'md'] }],
});
if (opened !== null) {
  const { text, size } = await api.files.readText(opened.handle);
  await api.files.release(opened.handle);
}
const saved = await api.files.save({ suggestedName: 'notes.txt' });
if (saved !== null) {
  await api.files.writeText(saved.handle, 'hello\n');
  await api.files.release(saved.handle);
}
```

- `open(options?)` → `{ handle, name, size } | null`（キャンセル時
  `null`）。`save(options?)` → `{ handle, name } | null`。
  `readText(handle)` → `{ text, size }`。`writeText(handle, text)` /
  `release(handle)` → `void`（`release` は存在しないハンドルでも成功）。
- `options.accept`: 最大 8 フィルタ。各 `{ description（64 文字まで）,
  extensions（1〜16 件、小文字英数字 1〜16 文字、`.` や `*` は不可） }`。
  ダイアログを狭めるだけで、全ファイル許可にはできない。
- `options.suggestedName`（save のみ）: パス区切り・`:`・制御文字・
  Windows 予約名（`CON` 等、拡張子付き含む）・末尾ドット/空白・128 文字超
  は `invalid-params`（黙って書き換えない）。保存フォルダは常に
  ユーザーがダイアログで選ぶ。
- ダイアログのタイトルはホストがマニフェスト名とロケールから作る
  （パックは指定できない）。モジュールが非表示、またはウィンドウに
  フォーカスが無いときは `permission-denied` でダイアログを開かない。
  ダイアログは全体で同時 1 つ、パック毎 10 回/分、3 回連続キャンセルで
  30 秒間 `rate-limited`。ダイアログ表示中にパックが停止したら結果は
  破棄され `disposed`。
- テキストのみ、UTF-8、最大 1 MiB（読み書きとも。超過は
  `quota-exceeded`）。不正な UTF-8 は `invalid-encoding`、BOM は除かれる。
  書き込みは同じフォルダの一時ファイル＋rename で原子的に置き換える。
- 保護パス（データディレクトリ、アプリのインストール先、リソース内）は
  ユーザーが選んでも読み書きとも `path-denied`。保存先の実行系拡張子
  （`.exe` `.bat` `.ps1` `.lnk` 等）・代替データストリーム（`:` 含み）・
  末尾ドット/空白の名前も `path-denied`。選択後にシンボリックリンクへ
  差し替えられたファイルや親フォルダの差し替えも、操作ごとの再検証で
  `path-denied` になる。
- エラー（`error.code`）: `permission-denied`、`invalid-params`、
  `invalid-handle`、`path-denied`、`file-error`（メッセージは errno
  コードのみ）、`invalid-encoding`、`quota-exceeded`、`rate-limited`、
  `disposed`。
- 既存の同意に `files` が無いパックが新しく宣言した場合は再同意が必要。
  バイナリ・読み書き両用ハンドル・ハンドルの永続化は対象外（後続）。

## フォルダ（M4c、権限 `folders`、読み取り専用）

マニフェストの `permissions` に `folders` を宣言し、実行同意で付与された
パックだけが使える（同意文言は「選んだフォルダ内の一覧表示とテキスト
読み取り」）。**パックは絶対パスを指定できない**。フォルダ選択は常に
main のネイティブダイアログ（`openDirectory`）で、返るのは不透明な
ハンドルとフォルダ名（basename）だけ。以後は相対パスで中身を指す。
ハンドルはこの起動の間だけ有効（永続化されない）。1 パック最大 8 件で、
超えると最も古く使ったものが失効する。他パック・他モジュールの
ハンドルは `invalid-handle`（存在を漏らさない）。

```js
const opened = await api.folders.open();
if (opened !== null) {
  const entries = await api.folders.list(opened.handle);
  const sub = await api.folders.list(opened.handle, { path: 'docs' });
  const { text, size } = await api.folders.readText(opened.handle, 'docs/notes.txt');
  await api.folders.release(opened.handle);
}
```

- `open()` → `{ handle, name } | null`（キャンセル時 `null`）。
  `list(handle, { path? })` → `[{ name, kind: 'file' | 'dir', size? }]`
  （1 階層のみ、名前順、`size` はファイルのみ）。`path` 省略・空文字は
  ルート。`readText(handle, path)` → `{ text, size }`（`path` 必須）。
  `release(handle)` → `void`（存在しないハンドルでも成功）。
- 相対パスは `/` 区切り。要素の `.` / `..` / 空 / `:` / `\` / 制御文字 /
  Windows 予約名（`CON` 等、拡張子付き含む）/ 末尾ドット・空白は
  `invalid-params`（黙って書き換えない）。深さ 16、全体 512 文字、
  要素 255 文字まで。
- 一覧は最大 1000 件。超えるフォルダは切り捨てず `quota-exceeded`。
  シンボリックリンク／ジャンクションと特殊ファイル（ソケット等）は
  一覧に出ない（リンク先は辿らない）。経路の途中にリンクがある
  `list` / `readText`、選択後に差し替えられたルートも操作ごとの
  再検証で `path-denied`。
- テキストのみ、UTF-8、最大 1 MiB（超過は `quota-exceeded`）。不正な
  UTF-8 は `invalid-encoding`、BOM は除かれる。読み取り量はパック毎
  32 MiB/分まで（超過は `rate-limited`）。
- ドライブルート（`C:\`、`/`）、保護パス（データディレクトリ、
  アプリのインストール先、リソース内）自身・その配下・それを含む
  祖先フォルダ、ホームディレクトリ自体は「広い範囲のフォルダ」と
  して、main のネイティブ警告ダイアログでユーザーが明示的に許可した
  場合のみ選べる（D10。許可はそのハンドル・その起動中のみ）。断ると
  `path-denied`。認証情報ディレクトリ（`.ssh` 等）自体やその配下は
  確認でも選べない。読み取り中に同意が取り消されると `disposed` に
  なり、テキストは返らない。
- 認証情報系は読めない: 相対パスのどの要素が `.ssh` / `.gnupg` /
  `.aws` / `.azure` / `.kube` / `.env*` / `id_rsa*` / `*.pem` /
  `*.key` / `*.pfx` / `*.kdbx` / `modulepack.secrets.*`
  （大小文字無視）に当たっても `readText` は `path-denied`
  （例 `.ssh/config`、`sub/.env`）。親の一覧には名前と `kind` が
  出る（存在は隠さない）が、そのディレクトリへ `list` で降りる
  こともできない。`modulepack.secrets.*` は本アプリ自身の
  シークレット保管ファイルで、広い範囲のフォルダを確認許可した
  ハンドルでも常に拒否される。
- ダイアログの規則は `files` と共通で予算も共有する（全体で同時 1 つ、
  パック毎 10 回/分、3 回連続キャンセルで 30 秒 `rate-limited`、
  非表示・非フォーカスでは開かない、表示中の停止は `disposed`）。
  タイトルはホストがマニフェスト名とロケールから作る。
- エラー（`error.code`）は `files` と同じ集合。既存の同意に `folders`
  が無いパックが新しく宣言した場合は再同意が必要。書き込み・再帰
  一覧・mtime 等のメタデータは対象外（後続）。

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
  （権限 `commands`）、`settings.get`（権限 `settings`）、
  `storage.get` / `storage.set` / `storage.remove` / `storage.keys`
  （権限 `storage`）、`network.fetch`（権限 `network`、`auth` は
  `secrets` も）、`secrets.has`（権限 `secrets`）、
  `files.open` / `files.save` / `files.readText` / `files.writeText` /
  `files.release`（権限 `files`）、`folders.open` / `folders.list` /
  `folders.readText` / `folders.release`（権限 `folders`）、`log.write`
- host → iframe events: `command.invoke`, `settings.changed`,
  `lifecycle.visible`, `lifecycle.dispose`, `theme.changed`, `lang.changed`
- エラーコード: `bad-request`, `unknown-method`, `invalid-params`,
  `permission-denied`, `quota-exceeded`, `write-failed`,
  `host-not-allowed`, `network-error`, `invalid-handle`,
  `path-denied`, `file-error`, `invalid-encoding`, `rate-limited`,
  `timeout`, `disposed`, `internal`
- 制限: 200 メッセージ/秒を超えると `rate-limited`、継続的な洪水で切断。
  リクエストのタイムアウトは 10 秒（`network.fetch` は fetch の
  タイムアウト＋5 秒、`files.open` / `files.save` / `folders.open` は
  ダイアログ待ちのため 10 分）。ホストは 5 秒ごとに ping し、
  15 秒応答が無いモジュールは「応答していません」表示になる
  （再読み込み / パック無効化を選べる）。

## 注意

- `activate` が例外を投げると、エリアに起動失敗が表示される。
- 無限ループ等で固まったモジュールは watchdog で検出されるが、同じ
  プロセスで動いている場合はホストも固まり得る（隔離の実測は
  `docs/open-questions.md` 参照）。
- 設定値は読取専用。モジュールから設定を書き換える API は無い。
