# mybatis-sql-expander

MyBatis のXMLマッパーに書いた動的SQL断片（`<if>` `<where>` `<trim>` `<foreach>` `<choose>`）を、
パラメータを埋め込んだ素のSQL（A5:SQL Mk-2などにそのまま貼れる形）に展開するライブラリと、
それをブラウザだけで使える単一HTMLのUI（通信一切なし）。

## 使いたいだけの人向け（開発環境不要）

このフォルダの **[`起動.bat`](起動.bat)** をダブルクリックするだけで、ツールがブラウザで開く。
Node.jsもビルドも不要（`起動.bat` は同じフォルダの **[`MyBatis SQL展開ツール.html`](MyBatis%20SQL展開ツール.html)**
を、入っていればMicrosoft Edgeで、無ければ既定のブラウザで開くだけの小さなランチャー）。
デスクトップからも使いたい場合は、`起動.bat` を右クリック→「送る」→「デスクトップ（ショート
カットを作成）」でショートカットを作れる。

以下は開発者向けの説明（ライブラリのAPI、UIのソース構成、ビルド方法）。

- 依存パッケージなし。ブラウザ/Node両対応のプレーンなES Modules。
- DOMParser等のXMLライブラリは使わず自前トークナイザで解析するため、
  `<if test="a < b">` のように属性値がXMLとして不正な現場のマッパーもそのまま読める。
- `test` 属性（OGNL式）は一切評価しない。文字列としてASTに保持するだけで、
  各 `<if>`/`<choose>` を有効にするかどうかは呼び出し側が `flags` で指定する。

## 使い方

```js
import { parseMybatisXml, getNodeIds } from './src/parser.js';
import { renderSql } from './src/renderer.js';

const xml = `
SELECT * FROM users
WHERE 1=1
<if test="name != null">
  AND name LIKE #{name}
</if>
<if test="ids != null">
  AND id IN
  <foreach item="i" collection="ids" open="(" close=")" separator=",">
    #{i}
  </foreach>
</if>
`;

const ast = parseMybatisXml(xml);

// AST中の <if>/<choose> の一覧（id・test文字列・choose の when/otherwise 一覧）を取得できる。
// これを見ながら flags を組み立てる。
console.log(getNodeIds(ast));
// -> [{ id: 'if:0', type: 'if', test: 'name != null' },
//     { id: 'if:1', type: 'if', test: 'ids != null' },
//     { id: 'foreach:0', type: 'foreach', collection: 'ids' }]

const sql = renderSql(
  ast,
  { name: 'Sato', ids: [1, 2, 3] },
  { 'if:0': true, 'if:1': true }
);

console.log(sql);
// SELECT * FROM users
// WHERE 1=1
//   AND name LIKE 'Sato'
//   AND id IN
//   (1,2,3)
```

## API

### `parseMybatisXml(source: string) => ast`

MyBatis断片を解析してASTを返す。対応タグは `<if>` `<where>` `<trim>` `<foreach>`
`<choose>`/`<when>`/`<otherwise>`。`<![CDATA[...]]>` は中身をそのままテキストとして扱い、
`<!-- -->` コメントは破棄する。未対応タグ（や、テキスト中の生の `<` のように空タグ名として
解釈される不正入力）が出現した場合は `MybatisParseError` を投げる。`err.message` に
`(line L, column C)` が含まれるほか、`err.line` / `err.column` / `err.offset` で位置を
プログラムから参照できる（UIのエラー表示に使用）。

`<if>` `<where>` `<trim>` `<foreach>` `<choose>` の各ノードには、タグ種別ごとの連番から成る
決定的な `id`（例: `if:0`, `foreach:1`）が文書順（ネスト非依存のpre-order）で振られる。
`<when>`/`<otherwise>` は独立IDを持たず、親の `choose` 内でのローカルindex（0始まり）で扱う。

### `getNodeIds(ast) => Array<{ id, type, test?, whens?, hasOtherwise? }>`

ASTを走査し、`flags` を組み立てるために必要な情報（`if`のtest文字列、`choose`が持つ
whenの一覧とotherwiseの有無）を一覧で返す。`where`/`trim`/`foreach` も参考情報として含まれるが、
これらはflags不要（内容や配列長から構造的に決まる）。

### `analyzeParams(ast) => { params, foreachNodes }`

UI（パラメータ表・foreachパネル）を組み立てるための解析API。ASTをスコープ認識付きで
走査し、以下を返す。

- `params: Array<{ name, usedAsHash, usedAsDollar }>`: 呼び出し側が値を用意すべき
  トップレベルの `#{}`/`${}` 名。ある `<foreach>` の `item`/`index` で束縛される名前は、
  その `foreach` の中でだけ除外される（外側のスコープで同名を使えばそちらは載る）。
  `test` 属性の中身はプレースホルダとして走査しない。`if`/`choose` の分岐は現在の
  選択に関わらず両方（すべて）のブランチを走査する。
- `foreachNodes: Array<{ id, collection, item, index }>`: 文書順（ネスト込み）の
  `<foreach>` 一覧。

### `rawLiteral(text) => value`

`#{}` に渡すと、`text` をクォートせずそのまま埋め込む特別な値を作る（`renderSql` の
`formatLiteral` が認識するマーカー）。Integer/Long/BigDecimal のようにJSの`number`へ
変換すると桁落ちしうる値を、入力文字列のまま無クォートで出したいときに使う
（例: `renderSql(ast, { amount: rawLiteral('123456789012345678901.123456789') }, flags)`）。
通常の文字列パラメータ（`typeof value === 'string'`）はクォート＆エスケープされる点との
違いに注意。

### `renderSql(ast, params = {}, flags = {}) => string`

ASTをSQL文字列に展開する。

- `flags['if:N']`: `true` ならその `<if>` の中身を出力、`false`/未指定なら出力しない。
- `flags['choose:N']`: `'when:K'`（K番目のwhenを選択）または未指定/該当なし
  （その場合 `<otherwise>` があればそれを使う。実際のMyBatisの挙動と同じ）。
- `<where>`: 中身が空ならタグごと消える。中身の先頭が `AND`/`OR`（大小文字問わず）なら
  それを除去して `WHERE ` を前置する。
- `<trim prefix prefixOverrides suffix suffixOverrides>`: 中身が空ならタグごと消える。
  `prefixOverrides`/`suffixOverrides` は `|` 区切りで複数指定可能（例: `"AND |OR "`）。
  先頭/末尾がいずれかに一致すれば1つだけ除去してから `prefix`/`suffix` を付与する。
- `<foreach item index collection open close separator>`: `params`（または外側の
  `foreach` の `item`/`index` スコープ）から配列を引いて展開する。配列が無い/空なら
  `open`/`close` を含めて何も出力しない。ネストした `foreach` から外側の `item` を
  参照できる。
- `#{name}`: `params`（または現在のforeachスコープ）の値をリテラル化して埋め込む。
  文字列はシングルクォートで囲み、内部の `'` は `''` にエスケープ。数値/真偽値は
  裸のまま。`null`/`undefined` は `NULL`。`Date` は `'YYYY-MM-DD HH:mm:ss'`
  （PostgreSQL想定）。`#{name,jdbcType=VARCHAR}` のような修飾子は無視する。
- `${name}`: クォートせずそのまま文字列化して埋め込む。
- 出力の整形として、タグの展開で生じた空行と各行末尾の余分な空白を取り除く
  （各行の行頭インデント自体は変更しない）。

## テスト

```bash
npm test
```

`node:test` + `node:assert` のみを使用（外部依存なし）。

## UI (`dist/index.html`)

`src/parser.js` / `src/renderer.js` / `src/ui.js` を1ファイルに束ねた、依存ゼロ・
通信ゼロのブラウザツール。ビルド済みのHTMLを**ダブルクリックで直接開けば動く**
（サーバー不要）。ビルドは同じ内容を2箇所に出力する。

- `dist/index.html` — 開発者向けの正規のビルド成果物。
- `MyBatis SQL展開ツール.html`（プロジェクト直下） — 一般ユーザ向けの入口。
  `起動.bat` がこのファイルを開く。

### ビルド

ソース（`src/parser.js` / `src/renderer.js` / `src/ui.js` / `src/index.template.html`）を
編集したら、以下で両方のHTMLを再生成する。

```bash
node build.mjs
```

`起動.bat` はビルド生成物ではなく手書きのファイルなので、`node build.mjs` を実行しても
上書きされない（CRLF改行が必須 — LF改行だと `chcp`/変数展開まわりで `cmd.exe` の構文解析が
壊れるため、編集する場合は改行コードをCRLFに保つこと）。

`build.mjs` は `export` キーワードを取り除きながら `parser.js`→`renderer.js`→`ui.js` の順に
連結し、テンプレートの `<script>/*__BUNDLE__*/</script>` に埋め込むだけの、依存パッケージを
使わない素朴な文字列結合ビルドです（バンドラ不使用）。`ui.js` はIIFEで包まれているため、
束ねられた `parser.js`/`renderer.js` のトップレベル関数名と衝突しない。

### 通信を行わないことの確認方法

`dist/index.html` 全体を検索しても `fetch` / `XMLHttpRequest` / `WebSocket` / 外部URLへの
`<script src>`・`<link>` は一切登場しない（すべてインライン）。ネットワークタブを開いた状態で
操作しても、初回のファイル読み込み以外にリクエストが発生しないことで確認できる。

### 手動動作確認手順

1. `node build.mjs` を実行し `dist/index.html` と `MyBatis SQL展開ツール.html` を最新化する。
2. `起動.bat` をダブルクリックする（または `dist/index.html` を `file://` で直接開く）。
3. **既定表示**: 左ペインにサンプルXML、右ペインに展開後SQLが最初から表示され、ダークテーマが
   既定になっていることを確認する。
4. **パース＆パラメータ表**: 左のテキストエリアを編集すると（数千行貼っても入力がカクつかず）、
   少し遅れて右のSQLとパラメータ表が更新されることを確認する。`#{name}` を追加すると
   パラメータ表に行が増え、`${col}` を追加すると `${}` バッジ付きの行が増えることを確認する。
5. **型推測と変更**: `userId` のような名前を含む `#{}` を追加すると型が自動でIntegerに
   なること、型セレクトを手動で変更すると即座に右のSQLへ反映されること（文字列はクォート、
   数値・真偽値は無クォート、DateはPostgreSQL形式、nullはNULLになる）を確認する。
6. **分岐パネル**: `<if>` のチェックボックスと `<choose>` のラジオボタン（whenまたは
   otherwise）を切り替えると、即座に右のSQLへ反映されることを確認する。ネストした
   if/choose がインデントされて表示されることを確認する。
7. **foreachパネル**: 要素数を変えるとパラメータ表に `collection名[0]`, `[1]`, ... の行が
   増減し、右のSQLの `IN (...)` 等が追随することを確認する。
8. **エラー表示**: XMLに未対応タグ（例: `<bind name="x"/>`）を書くと、赤字で行・列付きの
   エラーメッセージが表示され、かつ直前の入力・直前の右ペインの出力が消えずに残ることを
   確認する。エラーを直したら自動的に消えることを確認する。
9. **コピー**: 「コピー」ボタンを押すとラベルが一瞬「コピーしました」に変わり、クリップ
   ボードに展開後SQLが入っていることを確認する。
10. **テーマ切替**: 右上のボタンでダーク/ライトを切り替え、リロードしても選択したテーマ・
    入力内容・パラメータ値・分岐の選択・foreachの要素数が復元されることを確認する
    （`localStorage` に保存されている）。
11. **クリア**: 「クリア」ボタンで確認ダイアログの後、入力・出力・保存内容がすべて初期化
    されることを確認する。
12. **レスポンシブ**: ウィンドウ幅を狭めると、左右2ペインが上下に積まれることを確認する。
13. **キーボード操作**: マウスを使わず Tab / Shift+Tab / Space / 矢印キーだけで、
    チェックボックス・ラジオ・select・ボタンすべてに到達し操作できることを確認する
    （すべてネイティブのフォーム要素なので追加対応は不要）。

`file://` で開くとブラウザによっては `navigator.clipboard` が使えない場合があるが、その際は
`document.execCommand('copy')` へ自動的にフォールバックする（それも失敗した場合はボタンが
「コピーに失敗しました」と表示される）。

`file://` オリジンでの `localStorage` の挙動を実ブラウザに近い形で確認したい場合は、
付属の簡易サーバーで `dist/` を配信することもできる（任意・本番利用には不要）。

```bash
node scripts/dev-server.mjs
# http://127.0.0.1:8934/ を開く
```

## デスクトップ版（exeインストーラ、`desktop/`）

`dist/index.html` をJavaFXの`WebView`でそのまま包んだ、インストール可能なWindowsデスクトップ
アプリ。**JS側（`src/`・`build.mjs`）は一切変更しない** — Javaコードはウィンドウを開いて
バンドル済みHTMLを表示するだけの薄いシェル。パーサー/レンダラー/UIのロジックは全部JSのまま。

### ビルド

```bash
node build.mjs                 # 1. dist/index.html を最新化(プロジェクトルートで)
cd desktop
./gradlew.bat jpackage         # 2. exeインストーラを生成
# -> desktop/build/jpackage/MyBatisSqlExpander-<version>.exe
```

前提: JDK 17（`gradlew`がGradle Toolchain経由で自動解決）、Windows上でのビルド、
WiX Toolset 3.x（`WIX`環境変数、または `C:\Program Files (x86)\WiX Toolset vX.X` に
インストール済みであること）。開発中に素早く動作確認したいだけなら `./gradlew.bat run` で
インストーラ無しに直接起動できる。

インストーラは**ユーザー単位インストール**（`--win-per-user-install`、管理者権限・UAC不要、
`%LocalAppData%\MyBatisSqlExpander` にインストールされる）。一般ユーザ向けに配布する
Windows専用の入口として、既存の `起動.bat` / `MyBatis SQL展開ツール.html` を置き換えるもの
ではなく、追加の配布手段という位置づけ。

### ハマった点（他プロジェクトでJavaFX+WebViewを組む際の参考用）

- **jpackageの`--runtime-image`に手動で作ったjlinkランタイムを渡すと`WebEngine.executeScript`が
  `EXCEPTION_ACCESS_VIOLATION`でJVMごと落ちる**（`-Xint`でJITを完全に切ると再現しないところまでは
  切り分けたが、根本原因は特定できていない）。`--runtime-image`を渡さずjpackage自身に
  jdeps解析で自動リンクさせると発生しない。手動で`--add-modules`を管理しようとせず、
  jpackageに任せるのが結果的に一番安定した。
- **バンドルしたHTMLを`jar:file:...!/index.html`のURLでそのまま`WebEngine`に読み込ませると、
  `localStorage`アクセスが全部`SecurityError: The operation is insecure`で失敗する**
  （スクリプト実行自体は普通に動く。`gradlew run`ではリソースがjarの外の裸ファイルとして
  ロードされるため発生せず、パッケージ後のexeでだけ再現する）。対策として起動時にバンドル
  リソースを実ファイルへ展開し、本物の`file://` URLとして読み込むようにした
  （[`MainApp.extractIndexHtml()`](desktop/src/main/java/com/mura/mybatissqlexpander/desktop/MainApp.java)）。
- **`Stage#setOnCloseRequest`内で`localStorage`を読もうとすると同じ`SecurityError`になる**
  （`jar:`対策後も再現。ウィンドウのclosingシーケンス中というタイミング自体が制限されている
  模様）。そのためウィンドウclose時の一回読みには依存せず、2秒間隔のポーリングで
  `localStorage`の変更を検知してファイルへ保存する方式にした
  （最大で直近2秒分の入力が失われうるが、実用上は許容範囲と判断）。
- WebViewの`localStorage`は`WebEngine#setUserDataDirectory`を設定しても実際には
  ディスクへ永続化されない（未解明）。上記の理由もあり、結局OS再起動をまたぐ永続化は
  Java側で素朴なJSONファイル（`~/.mybatis-sql-expander/state.json`）へブリッジする形にした。

## ライセンス

[MIT](LICENSE)
