# Spec: OSS共通UIの境界と共通パーツの規約

## 配置

`ui/` はブラウザで直接利用できるES moduleとCSSを保持する。ホストはAPI関数、利用者・プロジェクト文脈、DOM rootを注入し、UIは認証tokenや保存層へ直接接続しない。

## 公開契約

- `@unson/brainbase-mcp/ui/outcome-knowledge`
- 対応するCSS

組織版はこれらを依存として利用し、組織固有のshell、組織切替、権限、承認、監査、外部接続だけを追加する。

Mana委任UI（`ui/outcome-mana`、そのCSSと`ui/icons/mana`）は、0.8.0の後に共通UIから外した。Unsonの実行基盤（Mana）に結びつくため、組織版の画面として`brainbase-organization`が持つ（横断ADR、brainbase-project ADR-011 U2）。

## 不変条件

- `unknown` を空や成功へ変換しない。
- mutation後のreadback契約を維持する。
- 顧客名、organization ID、URL、秘密、brandingを含めない。
- OSS機能を組織版で削除しない。


## CSS の差分検査

共通の見た目は OSS の [トークン](../../ui/brainbase-tokens.css)、[workspace-kit](../../ui/workspace-kit.js)、[Graph 共通 CSS](../../ui/graph-view-shared.css)、[ローカル Web 外枠](../../ui/local-web-shell.css)を使う。[標準テーマ](#標準テーマ2026-10-30)の紺、ミント、グレーと Noto Sans JP（本文400、見出し・操作500）を新規 UI の基準にする。既存コンポーネントの書体・ウェイト契約を変更する場合は影響する画面を確認する。組織版は OSS の正式 npm を exact pin し、lockfile で再現する。配布コピーから共通 UI や判定器の別正本を作らない。

| 規則 | 強制する検査 |
| --- | --- |
| 色の直書きとリテラルの `var()` フォールバックを避ける | `color`。既定値の例外は OSS の `ui/brainbase-tokens.css` の単一のトップレベル `:root` にある `--bb-*` 定義 |
| 共通 CSS を拡張し、ページ専用スタイルシートの追加と共有トークンの上書きを避ける | `page-css`、`token`。文書化済みの色注入点と計測用の数値プロパティを利用できる |
| 承認済みフォントと通常の cascade を使う | `font`、`important`。テーマのフォント参照を使う |
| インラインで見た目を組み立てない | `inline`。DOM 計測の指定値は CSS カスタムプロパティで渡せる |

世界ビューでは、集約ボタンが操作パネルに重ならないよう、実測した下端からの距離を `--bb-world-agent-cluster-bottom` に px で渡す。

### ローカルと CI の契約

```sh
npm ci --prefix scripts/css-ratchet --ignore-scripts --no-audit --no-fund
node scripts/css-ratchet/check.mjs --repo . --scope oss --base "$BASE_SHA" --head "$HEAD_SHA"
node --test tests/ui/css-ratchet.node.mjs
```

Node 20 以降。両 SHA は完全な40桁のコミット ID を渡す。Git の一意な merge-base と head を比較し、追加・変更行に交差する宣言を head の blob から読む。行の途中を変更した場合も宣言全体を読む。同一行に複数宣言があればすべて交差する。通常の改名は既存行を引き継ぎ、コピー、対象スコープに入る移動、OSS の共通スタイルシート境界をまたぐ改名を追加扱いにする。終了コードは合格が 0、違反やソースの読取・解析失敗が 1、引数や Git 履歴の異常が 2。CI の `check-pr-brainbase-line` は同一 repo から develop への PR で同じ入口を実行する。

OSS の `ui/` と `src/`、組織スコープの `apps/web/public/`、`apps/web/server.mjs`、Basecoat の入力 CSS を対象とする。Unson スコープは `public/`、`server.js`、`server/bootstrap/static-routes.js` を対象とする。Unson のルートのフォールバック HTML はこのルート実装にあり、デバイス認証画面は組織版パッケージが所有する。Unson の `vendor/` と `docs/` の生成物は対象外で、そこから `public/` にコピー・移動したソースは追加扱いになる。CSS、HTML、JS/TS/JSX/TSX を読み、HTML の `style` 属性と `<style>`、静的な HTML 文字列・テンプレート、`css` タグ付きテンプレート、JSX の style prop、DOM/CSSOM の直接代入と `setAttribute` / `setProperty`、静的な canvas の fill/stroke 色を検査する。OSS の二つの生成済み vendor JS と組織の生成済み Basecoat CSS は対象外。Basecoat は組織の再生成一致テストで確認する。docs、fixture、SVG、実行時データ・文字列連結・DOM API の別名経由で組み立てられる見た目はレビュー対象とする。ウェイトの役割、共通部品の適合、ローカルの動的 stylesheet 登録も実装を見て確認する。

### 例外

CSS では対象の直前に `/* bb-css-allow important reason="OSの動き抑制を保つため既存ライブラリの指定に優先する" until=2027-01-15 approval=UNS-123 */` の形で置く。HTML は要素の直前に同内容の HTML コメント、JavaScript は対象文の直前に同内容のコメントを置く。新しいスタイルシートの `page-css` 例外は先頭コメントに置く。各コメントは一規則、一対象に適用する。理由には必要な振る舞いと共通部品で満たせない点を書き、期限の最終日は UTC で数える。承認は UNS または GitHub PR／レビューへの参照を記載し、レビュー時に人の承認と範囲を確認する。

### 検査 CLI の配布と撤回

現行の npm パッケージは従来の公開物を配布する。検査 CLI を先行導入する CI は、OSS develop にマージされたコミットの完全 SHA を固定する。信頼済みの取得経路でコミット ID とツリーに照合した `scripts/css-ratchet/` の4つの `.mjs`、`package.json`、`npm-shrinkwrap.json` だけを CI の一時ディレクトリに配置する。

配置先を `npm ci --prefix <dir> --ignore-scripts --no-audit --no-fund` で初期化し、`node <dir>/check.mjs --repo <worktree-root> --scope organization --base <sha> --head <sha>` を実行する。Unson の consumer は同じ CLI に `--scope unson` を渡す。正式 npm への CLI 収録は別のリリースで扱う。正式版を取り込む場合は exact pin に切り替え、暫定取得を外す。先に consumer の接続を戻せば OSS の CI と判定器を独立して撤回できる。

公開 fork の PR ではこの self-hosted ジョブをスキップする。既存の権限で fork に広げるには、メンテナーが差分をレビューして信頼済みの同一 repo の head へ移す運用が必要。fork からの直接検査には、信頼済みの CLI が fork の blob をデータとして読む隔離 CI 経路の別途承認が必要。

## 共通パーツを使うときの原則

**不要なセカンダリラベルや説明を避ける。レイアウトに説明させる。**

`ui/workspace-kit.js`、既存画面、利用できるカタログは部品を探す参考にできる。用途に合う既存部品の再利用を推奨するが、カタログの参照・取得・部品利用は必須ではない。合う部品がない・見つからない・不適合なら、画面固有の部品を作って進めてよい。カタログへの追加やデザイン確定を機能開発の前提にせず、後から共通化すると便利なものだけ整理する。資料の参照権限がなくても手元の既存ソースで継続できる。

正本は本体の実装と正式な共通部品で、カタログは見本。採用時は対象版との差を確認する。独自部品の作成と、既存の共通部品の改変・複製による別正本化は区別する。共通部品やトークンの変更で他画面へ影響する場合は、影響範囲を確認し、既存の所有境界・承認・互換性の手順に従う。画面ごとの共通部品のコピーやホストからのCSS上書きを増やさない。説明を減らしても、未確認・取得失敗・権限・再試行・保存後のreadback情報は隠さない。

### ページヘッダー

- `workspaceTopbar(document, { title, query })` はタイトルと任意の検索欄を持つ共通バー。検索が不要ならqueryを省略する。返されたheaderの `setQuery(input | null)` で所有元のinputとhandlerを保持して検索を更新でき、最初の子要素は常にh1。本文と同じcanvas背景、文字20px/28px・weight600、上12px・下16px・左右32px（高さ56px）。下線・装飾は付けない。寸法は `--bb-page-header-*` / `--bb-page-title-*` を参照する。スクロール領域の上端へsticky固定し、本文やfocus対象を隠さない。ホストはバーの直下に追加の上余白を入れない。
- `workspaceSearchControl(document, { input })` は幅240px・高さ36px・文字13px・アイコン16pxの共通検索部品。白い面と通常の枠を持ち、ヘッダー内と本文操作帯で同じ部品を使う。入力の値・検索処理・ラベルは所有元が渡す。
- 件数、追加ボタン、画面固有のフィルターは本文の操作帯に置く。全ページ共通の用途が定義されていない3点メニューは追加しない。
- 世界のような没入型キャンバスはヘッダーを出さず、画面上端から内容を表示する。
- 単独ページの本文見出しもH1とし、`--bb-page-title-font-size` / `--bb-page-title-line-height` / `--bb-page-title-font-weight` を参照する。画面・viewportごとのサイズを定義しない。
- `workspacePageHeader` のleadは60字以内・1文までを表示し、それを超える全文は既存 `workspaceHelp` の「？」へ置く。`help` で明示の補足も渡せる。長いleadの全文に補足を続け、説明を失わない。権限を含むleadを呼び出し元で組み立てる場合は `preserveLead: true` で自動分割を止め、操作説明だけを `help` に渡す。状態・権限・失敗・出典は説明と分けて維持する。
- `workspacePageHeader` は本文の説明・出典・操作を組み立てる既存部品。共通バーを使うホストは `.bb-ws-has-topbar` で重複タイトルを省き、固有の操作や説明を保持する。

### 文字の濃さと主ボタン・失敗のカード

- 主ボタン（`.bb-ws-button.is-primary`）は `--bb-color-action` の地と枠、`--bb-color-action-text` の文字、hoverは `--bb-color-action-hover`。白い面の上でも普通のボタンより強く見える。画面のCSSで主ボタンの色を上書きしない。
- 11〜13pxの文字は、背景に対して4.5:1以上の色を使う。パンくずは `--bb-color-muted`。`--bb-color-quiet` は #f6f6f8 の上で4.17:1と4.5:1に届かないので、読ませる文字に新しく使わない（既存の28か所は画面ごとに直す）。淡い危険の面（`--bb-color-danger-soft`）の上の文字は `--bb-color-inline-error`。
- 色を直すときは、トークンの値ではなく使うトークンを替える（共通トークンの既定値は OSS のトークン正本を参照）。
- `workspaceErrorCard` は既定で閉じた通知。画面の中身の代わりに置く失敗（一覧全体を読めなかった、など）には `open: true` を渡し、理由と「0件ではありません」を最初から見せる。

### 詳細パネル

- 常設の右詳細列ではなく、項目を選んだときだけ右から開くdrawerを使う。
- 継続して内容が更新される詳細は `workspaceDetailDrawer` を使う。`setContent` は内容更新、`open` は明示的なユーザー操作や詳細リンク、`close` は終了、`dispose` は画面破棄に対応する。
- 単発の詳細は `workspaceDialog(..., { presentation: 'drawer' })`。ホスト所有のdialogは `workspaceApplyDrawer` / `workspaceCloseDrawer` を使い同じ幅・開閉モーション・reduced motionへ揃える。
- Escape、背景クリック、閉じるボタン、モーダルのfocus制御、閉じた後の選択行へのfocus復帰を保持する。非同期応答が来ても、閉じたdrawerを勝手に開き直さない。画面離脱時は破棄して古い応答が前画面を復活させない。
- 背景クリックで閉じる動作は `closedby="any"` をブラウザに任せる。未対応のブラウザ（Safari）だけ、機能検出のうえでポインタ位置の判定を使う。どちらも `cancel` と同じ終了処理を通る。
- 知識・議事録は `detailPresentation: 'drawer'` を明示できる。互換性のため未指定時は既存のinline表示を保持する。会議作成、保存結果、失敗、再試行も到達可能な状態に保つ。

### 所有と変更手順

共通UIとトークンはこのOSSリポジトリ、組織のルーティング・認証・権限・監査は組織ホスト、テナントの値は設定リポジトリが所有する。[所有境界ADR](../architecture/oss-organization-ui-ownership.md)に従う。ブランド資料とトークンの役割も同ADRを参照する。

共通部品の変更はOSSへ先に実装・テストし、正式公開npmのexact pinを組織ホストへ取り込む。ホストによるコピー、共通CSSの上書き、DOM監視での共通部品の移設は避け、明示的なオプションとライフサイクルで合成する。

### Webの機能の選び方

`ui/` のHTML・CSS・ブラウザ側JavaScriptを書く前に、`modern-web-guidance`（版は `package.json` のdevDependenciesに固定）で該当するガイドを読む。手順は `.claude/skills/modern-web-guidance/SKILL.md`。一部のブラウザが未対応の機能は、機能検出つきの代替を残す。`tests/ui/modern-web-legacy-scan.test.mjs` が `ui/` に古い書き方が入るのを止めるが、機械的に見るのはガイドの約20%である。

対応ブラウザの基準は、機能ごとのBaselineの区分で決める。2026-11-12時点の `ui/` の使い方（`:has()`、`color-mix()`、`dvh`、`inert` を代替なしで使う）を追認したもので、変えるときはこの節を先に直す。

- Widely available: そのまま使う。
- Newly available: 使ってよい。無いブラウザで操作が止まる機能は、機能検出つきの代替を置く。
- Limited availability（主要ブラウザのどれかが未対応）: 無くても操作が完結する上乗せとしてだけ使う。代替は既存の処理を機能検出で囲んで残す。例は `closedby`。

### 検証

desktop/mobile、長いタイトル、スクロール時の固定、詳細の開閉とfocus復帰、画面遷移、読み込み・未確認・失敗・再試行・保存結果を確認する。API/認証/権限/readbackの契約は見た目と別に維持する。合成fixtureでテストし、本番データを公開テストへ入れない。

### 一覧の操作帯

- `workspaceCompactToolbar(document, { root, query, filters, sort, reset })` は、左の `primary` slotと右の文字検索・フィルター・並べ替えを1列に組み立てる。渡したinput、reset、`workspaceCombobox`の状態とhandlerは所有元で維持する。
- フィルターは文字と右の `⌄` を1つのtriggerに含める。条件適用中は淡いブランド面と識別可能な名前を使い、同じ位置を独立した解除 `×` へ切り替える。幅が変わって隣の操作を動かさない。解除後はtriggerへfocusを戻す。
- 並べ替えは既存comboboxのtriggerを使い、1回で候補を表示する。filter/sortはマウスとキーボードの両方で排他的に開き、破棄時にlistenerを外す。
- `.bb-ws-neutral-controls` は画面単位の明示適用。入力は通常の枠とcaretを使い、ボタンのキーボードfocusは中立色で示す。hover・expandedの枠やメニューの状態も共通規則に揃え、画面別の競合する色を増やさない。他画面へ自動適用しない。
- 議事録は `toolbarPresentation: 'compact'` を明示する。未指定は既存のexpanded表示を維持。通常の読込完了文は隠し、空状態は一覧内、失敗/再試行/保存結果は操作帯の下、詳細ロードはdrawer内に表示する。更新順でもカードの構造と日付見出しを保ち、日時未登録の会議も実際の更新順から動かさない。


### Tab strips

`workspaceTabList(root)` adds the opt-in `bb-ws-tabs` class to an existing strip and returns the same node. It is idempotent and adds no listeners, roles, IDs, selection state or lifecycle. Hosts can use the class directly; load `workspace-kit.css` and the shared tokens. Tab buttons retain `aria-selected`, destination links retain `href`/`aria-current`, and exclusive view buttons retain `aria-pressed`. Their owner keeps existing click, keyboard, focus and asynchronous behavior.

The shared appearance is 44px high, 13px text at weight500, no gap and 12px internal horizontal padding. Hover does not change foreground or background. The 1px baseline and 2px selected indicator share the same bottom edge. Strips scroll horizontally within their own bounds, preserve hidden nodes and show keyboard focus. Layout gutters and vertical margins remain the host's responsibility. Use `bb-ws-tab-count` only for existing counts, and `bb-ws-tabs--summary` when a tab already has a secondary line.

`workspaceTabStrip(root, { memoryKey, appearance })` is the opt-in for keyboard switching and a sliding indicator ([Story](../stories/story-shared-tab-strip-keys-and-indicator-v1.md)). It applies `workspaceTabList` and returns `{ root, update, destroy }`; calling it again on the same root returns the same controller. On a `role="tab"` child, ←/→ move to the previous/next tab and wrap, Home/End go to the first/last; hidden and disabled tabs are skipped and modified keys are ignored. Selection is made by calling the tab's own `click()`, so the host's handler stays the owner. Only the selected tab has `tabindex="0"`. When the host redraws after a key move, focus returns to the new selected tab and it is scrolled into view, unless the viewer has moved focus elsewhere. The 2px indicator becomes one `::after` bar that slides between tabs; strips redrawn as new nodes pass the same `memoryKey` so the bar slides from the previous position. A host that replaces the children of a kept root calls `update()` after drawing. Reduced motion removes the slide. When a tab cannot be measured, the per-tab indicator above stays.

The optional `appearance: 'prominent'` applies `.bb-ws-tabs--prominent`, the shared card-inbox appearance: 43px tabs, 14px text at weight500 (selected 600), 16px horizontal padding, 4px gap, `--bb-tab-prominent-ink` foreground/2px indicator (defaults to `--bb-color-accent`) and `--bb-tab-prominent-hover` (defaults to `--bb-inbox-tab-hover`). At 768px and below it wraps with 10px horizontal padding and uses a per-tab underline. The card inbox explicitly selects this variant; ordinary inbox and unspecified strips keep their prior appearance. Selection uses the existing ARIA state; hosts call `update()` after updating kept strips. Use the shared variant instead of importing inbox CSS or copying its selectors into hosts. Container placement and margins stay with the host; prominent strips do not draw a baseline, so the host toolbar owns its bottom border. The optional ink/hover properties are resolved with fallbacks on the strip instead of root aliases, preserving scoped accent/hover customization. A host with a different local accent can explicitly inject `--bb-tab-prominent-ink: var(--bb-color-action)` on its toolbar without overriding shared selectors.

Application must be explicit: do not style every `role=tablist` globally. Task list/kanban/Gantt view modes remain unmarked and retain their existing segmented appearance. Search toolbar placement and intake-page styling are independent changes. Organization hosts consume the published exact-pinned package; source-backed previews do not replace that release gate.


### 検索帯（明示適用）

`workspaceSearchBand(document, { root, query, filters, sort, reset, onResetSort })` は共通の検索帯を組み立てる。左は `primary`、右は文字検索 → `scopeSlot` → フィルターアイコン → 並べ替えアイコン。ホストが渡したinput、各条件、comboboxとhandlerの所有は変えない。`destroy()`で追加listenerとpopoverを破棄する。既存 `workspaceCompactToolbar` と各画面の既定表示は変更しない。

- 本文のスクロール領域で共通ヘッダー直下に固定（`--bb-search-band-header-height` は共通ヘッダー高に追従）。高さ56px、操作高さ32px、上下12px、下線とその下12px。スクロール領域と本文外枠の配置はホストが所有する。
- 検索は180px上限の薄灰・枠なし楕円。入力があると選択面へ変わる。scope選択は内容幅で伸縮し、複数時は「N件選択中」の選択面を使う。色・寸法は `--bb-search-band-*` で定義する。
- 右の操作は24px幅のアイコンで、互いの間は4px。適用時は選択面と太い線、名前にも「適用中」を含める。解除操作は各popoverの内部に置き、フィルター解除は左右中央。queryとscopeはフィルター解除で変えない。
- `workspaceDropdownChevron(document)` は10×6px、線幅1.2、丸端の浅いV字SVG。装飾として `aria-hidden`、クリック・focus・名前は親triggerが所有する。画面ごとの文字グリフ・上下位置補正を増やさない。

`workspaceCombobox` の複数選択は `multiple: true, values: string[]` と `onChange(values, option)` で使う。空値の候補は全選択解除。選択後も開いたまま、選択はチェックのみ、背景はhover時のみ。Arrow/Home/End/PageキーとEnter/Space、Escape/Tab、外側クリックの閉じる操作を保持する。スクロールは候補一覧の内部だけを動かし、同じoptionsと値の `update` でDOMを作り直さない。

- `renderIcon(option)` は表示用Nodeを返す。画像値・名称はホストの選択肢から渡す。
- `showHints: false` で識別子などの補足表示を隠す。`showCount: false` は単純な件数のみ隠し、候補なし・表示上限の案内は残す。
- `searchable: false` は入力欄を出さずlistboxにfocusする。`align: 'end'` はtrigger右端にpopupを揃える。長い候補一覧のscrollbar余白は両側に確保する。

議事録は `toolbarPresentation: 'search-band'` でこの共通部品を選ぶ。`hostFilters` は `placement: 'scope', multiple: true, values, options, renderIcon, showHints: false, onChange` を受け取る。任意の `matches(entry, values)` は取得済みの一覧を絞り込む。候補の可視性・許可、複数scopeの取得と合算、URL状態はホストが所有し、OSSが組織の認可や取得経路を変更しない。

議事録の `serverSearch: true` は、キーワードを一覧APIの `query` として送る。入力が300ms止まってから送り、IMEで変換している間は送らない。変換が確定してから送る。続きを読むときは同じ `query` に `cursor` を付ける。古い応答は捨てる。検索の応答では `absence_confirmed` が `false` でもよいが、真偽値でなければ受け付けない。サーバーが本文や参加者で一致させた会議は、タイトルに語がなくても一覧から外さない。タブ・期間・参加者・確認状態・並べ替えは、読み込んだ一致結果に対してこれまでどおり画面側で適用する。未指定または `false` なら、従来どおり読み込んだ会議名と議事録名だけを画面側で絞り込む。

ホストは `emptyListMessage` で、条件を指定していない空の一覧に表示する案内を渡せる。検索・絞り込み中、追加ページがある場合、取得失敗時にはこの案内を表示しない。未指定なら従来の案内を使う。

`refresh({ quiet: true })` は既存結果を保って再取得し、正常な更新時に一時読込文で本文を押し下げない。失敗と再試行は隠さない。選択中のscope rootと開いたメニューを差し替えず、スクロールとfocusを保つ。

会議作成は一覧scopeとは独立して `createProjectOptions()` と `createProjectValue()` で保存先を選べる。候補にない保存先は送信せず、`createMeeting(payload, projectCode)` へ明示scopeを渡す。ホストが既存の認可・mutation・詳細readbackを担当する。callback未指定は従来の `mutate` を保つ。作成可否は引き続きホストの `canCreateMeeting` で決まる。

ホストは `createBodyLabel` と `createBodyPlaceholder` で、作成フォームの本文欄の見出しと入力案内を渡せる。送信する値と項目名（`initial_body`）は変えない。未指定または空文字なら従来の「本文（任意）」「会議の本文を入力」を使う。

保存先が現在の一覧scope外なら、ホストは明示保存先でreadbackした後、`shouldOpenCreatedMeeting(created, projectCode)`でfalseを返せる。UIは一覧条件を変えず作成drawerを閉じ、誤った一覧scopeで詳細を再取得しない。未指定は従来の詳細表示を保持する。


### 標準テーマ（2026-10-30）

共通トークンの既定は紺の操作色とミントの補助面、Noto Sans JPです。本文はweight400、見出し・操作は500。余白・寸法・状態の意味は変えません。mintは小さい前景文字や白文字ボタンに使わず、操作前景は紺を使用します。警告・成功・失敗は既存の意味色を保持します。

フォント本体の配信方法はホストが所有します。共通部品は `--bb-font-sans` と `--bb-font-weight-body` / `--bb-font-weight-medium` を読み、フォント取得不能でもシステム書体で機能を維持します。


### Area navigation host presentation

`createAreaNav` keeps its existing presentation when the following options are omitted. `sectionIconFor(section)` can return a decorative `Node` or `null` for a section heading link. The component wraps the icon in `.bb-area-section-icon[aria-hidden="true"]` and keeps the visible label separate; the label, destination, current state and hidden-screen fallback remain owned by the navigation. The icon is created once per section and retained across `show`, `setHidden`, `setCount` and `setLinks`. Plain headings do not display the icon. `sectionLinkClassName` adds a host class only to heading links, independently of `linkClassName` for area and supplied section links.

Hosts set the following custom properties on their navigation container instead of overriding shared selectors. Every fallback preserves the existing appearance:

| Custom property | Default |
| --- | --- |
| `--bb-area-nav-gap` | `2px` |
| `--bb-area-section-gap` | `2px` |
| `--bb-area-section-links-gap` | `2px` |
| `--bb-area-section-margin-top` | `var(--bb-space-4)` |
| `--bb-area-footer-margin-top` | `auto` |
| `--bb-area-footer-padding-top` | `var(--bb-space-4)` |
| `--bb-area-section-label-padding` | `0 10px 4px` |
| `--bb-area-section-label-color` | `var(--bb-color-rail-muted, var(--bb-color-muted))` |
| `--bb-area-section-label-font-size` | `11px` |
| `--bb-area-section-label-font-weight` | `var(--bb-font-weight-medium)` |
| `--bb-area-section-label-letter-spacing` | `.04em` |
| `--bb-area-section-link-padding-top` | `4px` |
| `--bb-area-section-link-gap` | `4px` |
| `--bb-area-section-link-indicator-display` | `inline` (`none` hides the decorative chevron) |

The heading link's padding-top token replaces the top edge of the label padding, as before. Presentation options do not change routing, remembered screens, section links, counts, keyboard focus or hidden-screen behavior. Hosts consume the published exact-pinned package for these options.

### セグメント型タブと絞り込み

- `workspaceTabStrip(root, { appearance: 'segmented' })` は外枠36px・内側30pxの囲みタブ。既存default/prominentの外観は変えない。選択状態・クリック処理は所有元、キー操作と選択面の移動・再描画後のfocusは共通部品が持つ。
- `workspaceFilterPopover` は幅280px・余白16px・角丸12pxの共通surfaceを持つ。`appearance: 'icon'` は36pxの絞り込みアイコンボタン。既存文字triggerは省略時のまま。条件やmenu semanticsは所有元が保持する。
- `setOpen(value, focus = false)` と `isOpen` が論理的な開閉の正本。閉じるとすぐaria-expandedをfalse、panelをinert/aria-hiddenにして非操作にし、180msで上へ8px移動しながら消したあとhiddenにする。開く動きは240ms。閉じる途中のhiddenを開閉判定に使わない。
- 再openは終了待ちを取り消す。`destroy()` は即時非表示・timer/listener清掃。Escapeはtriggerへfocusを戻し、reduced motionでは終了を待たずに非表示にする。DOM監視や見本専用のghostコピーは本体へ持ち込まない。

### Directory filter choices and applied conditions

`workspaceFilterOption(document, { label, count, checked, disabled, role, attrs, onClick })` returns a button with separate check, label and count cells. `count` may be an unknown/partial description and is never inferred as zero. Selection is expressed by `aria-checked` and a check, with a neutral background; only hover paints the row. Callers retain condition changes, dismissal and focus.

`workspaceFilterChip(document, { label, onRemove, attrs })` provides the shared mint applied-condition surface and individual remove action. The host retains removal and focus behavior. Search-bearing topbars use `--bb-page-header-inline-end` (default `--bb-space-5`) to align the search edge with the host content gutter.

The shared review orange is `--bb-color-review`; the inbox approval stripe aliases this token. Knowledge directory type labels use explicit type tokens and retain their text. `judgment`/`decision` and `document`/`knowledge` aliases share their respective type color; missing or unrecognized types retain the neutral label.
