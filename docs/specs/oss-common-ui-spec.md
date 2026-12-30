# Spec: OSS共通UIの境界と共通パーツの規約

## Imported record composition (explicit opt-in)

`createOwnShareView({ presentation: 'details-only', onState, detailCopy })` keeps
the existing read-only snapshot client and routes, but does not generate its
standalone header, search form or duplicate ledger. `search(query)` still reads
the existing snapshot search and notifies `onState(readState)` at loading and
completion. Its original results, total, truncated flag and handover identity
remain available in `state.search`; a failed or unknown read is never an empty
result. Hosts compose existing authorized data only, and join records by exact
ID only when the two sources' handover graph ID and digest both agree.

`openEntity(id, { opener, expectedHandover })` opens the shared detail drawer.
The expected graph ID and digest are copied at activation (or from the current
successful search when omitted), and must match the detail response. The
returned entity ID must match the requested ID. A changed current snapshot also
invalidates the detail; matching names never establish identity. Pending names
and relation counterparts obey the same snapshot check. A refresh retains an
existing detail while loading, but a completed unreadable, denied, missing or
different snapshot invalidates pending detail reads and removes the old detail.
Relation
navigation and retry retain the expected snapshot. The drawer preserves aliases,
summary, validity, project goal/status, decision rationale and relation details.
`detailCopy` may supply `title`, `kicker`, `outgoingTitle`, `incomingTitle`,
`outgoingEmpty` and `incomingEmpty`; omitted copy retains existing wording.
`opener` may be a Node or a supplier of the current trigger. Native dismissal,
focus return and reduced motion use `workspaceDetailDrawer`. `closeDetail()`
invalidates pending reads; `destroy()` force-disposes the drawer and invalidates
all pending reads. Late same-ID responses, including close then reopen, cannot
replace a newer selection or reopen a closed drawer. Omitting the presentation
preserves the existing standalone list, inline details and personal behavior.

`workspaceStepBand(document, { facts, label, steps, value, onChange })` composes
host-owned facts beside an ordered sequence of `{ id, label, status, complete,
disabled }` steps. Completion is explicit and independent of selection or counts.
Its returned Node has `update(value)`; activation calls the host without changing
the controlled value. The band uses existing paper/accent tokens and stacks on
narrow screens. No organization or permission decision is embedded.

`workspaceCandidateChoices(document, { label, items, value, disabled, onChange })`
renders only supplied `{ value, label, reason, quiet, disabled }` choices as named
native buttons with `aria-pressed`. It returns a Node with
`update(value, { disabled })`. Choice activation never confirms or saves anything;
the host owns lawful candidates, defaults and persistence. Native Tab/Enter/Space
remain available. Selection uses a visible check as well as the existing mint
surface; unknown selection stays unselected.

The `.bb-intake-candidate-*` classes explicitly compose existing card rows,
buttons, notices and skeletons for a review list. Their desktop columns, wrapped
candidate text, quiet completed rows and result-check motion are shared; mobile
stacks the same cells and reduced motion removes the check animation. Applying
these classes does not change other screens' default row or button presentation.

The matching `.bb-intake-mapping` and `.bb-intake-promotion` classes compose
host-supplied card cells, status pills and choices. A settled row retains its
content while reducing its padding; its height is never fixed. Mapping author
cells marked `.bb-intake-by` move below the other cells when six columns no
longer fit. Small screens stack the same information. A selected replacement may
explicitly mark `.bb-intake-current.is-replacing` for a strike-through preview;
that presentation never implies that a write succeeded.

`workspaceHelp({ appearance: 'toolbar' })` explicitly adds a 32px question-icon
control and the shared compact explanation surface. Omitting the appearance
preserves existing help. Accessible description, Escape priority and focus
behavior stay with the existing help controller. `workspaceActionIcon` also
provides the decorative `help` and `arrow-right` symbols.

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


## 共通パーツを使うときの原則

**不要なセカンダリラベルや説明を避ける。レイアウトに説明させる。**

`ui/workspace-kit.js`、既存画面、利用できるカタログは部品を探す参考にできる。用途に合う既存部品の再利用を推奨するが、カタログの参照・取得・部品利用は必須ではない。合う部品がない・見つからない・不適合なら、画面固有の部品を作って進めてよい。カタログへの追加やデザイン確定を機能開発の前提にせず、後から共通化すると便利なものだけ整理する。資料の参照権限がなくても手元の既存ソースで継続できる。

正本は本体の実装と正式な共通部品で、カタログは見本。採用時は対象版との差を確認する。独自部品の作成と、既存の共通部品の改変・複製による別正本化は区別する。共通部品やトークンの変更で他画面へ影響する場合は、影響範囲を確認し、既存の所有境界・承認・互換性の手順に従う。画面ごとの共通部品のコピーやホストからのCSS上書きを増やさない。説明を減らしても、未確認・取得失敗・権限・再試行・保存後のreadback情報は隠さない。

### ページヘッダー

- `workspaceTopbar(document, { title, query, tabs, tools })` keeps its H1 visible in a dedicated 52px first row. Existing tabs, search and tools occupy the next row; on narrow screens they wrap below the title. The title row has no divider, inset shadow or card frame. Tab baselines and selected indicators remain. Use shared spacing and typography tokens, keep H1 first, and keep the complete header sticky. Pages without controls show only the title row.
- `alignment: 'content'` または生成後の `setAlignment('content' | null)` は、desktop（761px以上）で左右gutterを `--bb-space-5` にし、H1だけ開始位置へ `calc(var(--bb-space-6) - var(--bb-space-5))` を足す明示opt-in。タイトル・タブ・道具の高さや文字、表示制御は変えず、省略時は従来どおり。760px以下は既存の共通mobile挙動を保つ。
- `setQuery(input | null)`、`setTabs(Node | Node[] | null)`、`setTools(Node | Node[] | null)` で内容を更新できる。検索inputの値とhandlerは所有元が保持する。同じinputを再指定しても包みを作り直さない。空slotはDOMを増やさない。道具の処理・名前・利用可否は呼び出す側が決める。
- `workspaceSearchControl(document, { input })` は幅240px・高さ36px・文字13px・アイコン16pxの共通検索部品。白い面と通常の枠を持ち、ヘッダー内と本文操作帯で同じ部品を使う。入力の値・検索処理・ラベルは所有元が渡す。
- タブの件数はタブ内、検索・追加・表示条件の道具は `tools` に合成できる。既存画面の本文操作帯は今回移設しない。用途の定まらない道具は追加しない。
- Canvas pages also show the shared title and use the remaining content area for their canvas.
- 単独ページの本文見出しもH1とし、`--bb-page-title-font-size` / `--bb-page-title-line-height` / `--bb-page-title-font-weight` を参照する。画面・viewportごとのサイズを定義しない。
- `workspacePageHeader` のleadは60字以内・1文までを表示し、それを超える全文は既存 `workspaceHelp` の「？」へ置く。`help` で明示の補足も渡せる。長いleadの全文に補足を続け、説明を失わない。権限を含むleadを呼び出し元で組み立てる場合は `preserveLead: true` で自動分割を止め、操作説明だけを `help` に渡す。状態・権限・失敗・出典は説明と分けて維持する。
- `workspacePageHeader` は本文の説明・出典・操作を組み立てる既存部品。共通バーを使うホストは `.bb-ws-has-topbar` で重複タイトルを省き、固有の操作や説明を保持する。

### 文字の濃さと主ボタン・失敗のカード

- 主ボタン（`.bb-ws-button.is-primary`）は `--bb-color-action` の地と枠、`--bb-color-action-text` の文字、hoverは `--bb-color-action-hover`。白い面の上でも普通のボタンより強く見える。画面のCSSで主ボタンの色を上書きしない。
- `workspaceButton(document, { size: 'compact' })` は行内操作用の明示opt-in。高さ32px、padding 0 12px、角7px、文字12.5px/500を使う。未指定の38pxボタンは変えない。compactボタンがdisabledならvariantによらずcanvas面・muted文字、枠なし・opacity 1にする。`variant: 'accent'` は単なる視覚面としてaccent-soft地・action文字・枠なしを使い、hover時も面を変えない。success状態やaria-pressedの意味は加えない。
- 11〜13pxの文字は、背景に対して4.5:1以上の色を使う。パンくずは `--bb-color-muted`。`--bb-color-quiet` は #f6f6f8 の上で4.17:1と4.5:1に届かないので、読ませる文字に新しく使わない（既存の28か所は画面ごとに直す）。淡い危険の面（`--bb-color-danger-soft`）の上の文字は `--bb-color-inline-error`。
- 色を直すときは、トークンの値ではなく使うトークンを替える（値の正本は組織版のデザイン）。
- `workspaceErrorCard` は既定で閉じた通知。画面の中身の代わりに置く失敗（一覧全体を読めなかった、など）には `open: true` を渡し、理由と「0件ではありません」を最初から見せる。

### 詳細パネル

- 常設の右詳細列ではなく、項目を選んだときだけ右から開くdrawerを使う。
- 継続して内容が更新される詳細は `workspaceDetailDrawer` を使う。`setContent` は内容更新、`open` は明示的なユーザー操作や詳細リンク、`close` は終了、`dispose` は画面破棄に対応する。
- 単発の詳細は `workspaceDialog(..., { presentation: 'drawer' })`。ホスト所有のdialogは `workspaceApplyDrawer` / `workspaceCloseDrawer` を使い同じ幅・開閉モーション・reduced motionへ揃える。
- Escape、背景クリック、閉じるボタン、モーダルのfocus制御、閉じた後の選択行へのfocus復帰を保持する。非同期応答が来ても、閉じたdrawerを勝手に開き直さない。画面離脱時は破棄して古い応答が前画面を復活させない。
- 背景クリックで閉じる動作は `closedby="any"` をブラウザに任せる。未対応のブラウザ（Safari）だけ、機能検出のうえでポインタ位置の判定を使う。どちらも `cancel` と同じ終了処理を通る。
- 知識・議事録は `detailPresentation: 'drawer'` を明示できる。互換性のため未指定時は既存のinline表示を保持する。会議作成、保存結果、失敗、再試行も到達可能な状態に保つ。

### 押したときの枠線と入力枠

- `workspaceInputMode(document)` は `<html data-input-mode="pointer" | "keyboard">` を付ける。既定とpointerdownでpointer、Tab・矢印キーでkeyboard。同じdocumentへの2回目の呼び出しは同じ戻り値（`{ destroy() }`）を返す。ホストは起動時に1回呼ぶ（OSSの `createLocalWebShell` は呼んでいる）。
- `workspace-kit.css` はpointerのとき、ボタン類（button、summary、a、role=button/tab/option/menuitem）の `:focus-visible` の枠線を消す。キー操作に入ると各部品の既存の `:focus-visible` が戻る。文字入力欄は対象外。画面ごとに `:focus` の枠線を足さない。
- `.bb-ws-neutral-controls` のボタン類は `:focus` ではなく `:focus-visible` で縁を濃くする。文字入力欄は従来どおり `:focus`。
- `workspaceFormRow({ appearance: 'boxed' })`（`.bb-ws-form-row.is-boxed`）は、文字入力・複数行・`workspaceCombobox` のtriggerを同じ枠・高さ36px・左端・幅にそろえ、入力中は淡いミントの地にする。開いた箱は欄と同じ幅・角・影・行の高さで、行の強調はキー操作のときだけ線を足す。未指定の行と、ほかの画面のcomboboxは変えない。
- `workspaceActionIcon(doc, 'more')` は「その他」の⋯。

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
派生した選択の名前には任意の `selectionLabel` をconstructor/updateへ渡せる。値と候補のチェックは変えず、triggerとaria-labelの表示名だけを揃える。省略・空文字では既存の選択要約を使う。

- `renderIcon(option)` は表示用Nodeを返す。画像値・名称はホストの選択肢から渡す。
- `showHints: false` で識別子などの補足表示を隠す。`showCount: false` は単純な件数のみ隠し、候補なし・表示上限の案内は残す。
- `searchable: false` は入力欄を出さずlistboxにfocusする。`align: 'end'` はtrigger右端にpopupを揃える。長い候補一覧のscrollbar余白は両側に確保する。

議事録は `toolbarPresentation: 'search-band'` でこの共通部品を選ぶ。`hostFilters` は `placement: 'scope', multiple: true, values, options, renderIcon, showHints: false, onChange` を受け取る。任意の `matches(entry, values)` は取得済みの一覧を絞り込む。候補の可視性・許可、複数scopeの取得と合算、URL状態はホストが所有し、OSSが組織の認可や取得経路を変更しない。

議事録の `serverSearch: true` は、キーワードを一覧APIの `query` として送る。入力が300ms止まってから送り、IMEで変換している間は送らない。変換が確定してから送る。続きを読むときは同じ `query` に `cursor` を付ける。古い応答は捨てる。検索の応答では `absence_confirmed` が `false` でもよいが、真偽値でなければ受け付けない。サーバーが本文や参加者で一致させた会議は、タイトルに語がなくても一覧から外さない。タブ・期間・参加者・確認状態・並べ替えは、読み込んだ一致結果に対してこれまでどおり画面側で適用する。`pagePresentation: 'table'` でも同じ。未指定または `false` なら、従来どおり読み込んだ会議名と議事録名だけを画面側で絞り込む。

議事録の `hideConfirmationState`（既定 `false`）は、確認の状態を使わない利用側のための汎用引数で、`true`（真偽値の `true` だけ）のときに限り効く。省略と `false` は従来と同じ表示・並び・操作を保つ。`true` では次を一覧・詳細・版の全経路で出さない。再描画、タブ切り替え、読み込み直し、キーボード操作でも戻らない。

- 一覧の確認済み／確認待ちの印（表では「確認」列。残りの列は1つ詰める）、詳細の見出し下の印と「確認」の行、版の履歴の状態表示と古い版の案内内の状態。
- 「この版を確認済みにする」操作と、その成功表示、保存後の「確認待ちです」の案内。確認操作の送信は行わない。
- 「確認待ち」タブ、「確認の状態」絞り込み、その条件チップ、おすすめの並び順「確認待ちを先に」。

古い保存値や古いURLが `waiting`、確認の状態による絞り込み、確認待ち優先の並びを指していても、それは使わない。`initialView: 'waiting'` は `all` として開き、並びは常に「会議が新しい順」、確認の状態の絞り込みは空に戻す。確認の状態そのものは変えず、正本の記録、API、権限、DBも変えない。ホストが渡す `versionActionExtensions` の中身は引数の対象外で、ホストが決める。

この引数で変わった `meeting-minutes-page.js` と `meeting-minutes/detail-view.js` は、`?capability=hide-confirmation-state-v1` の別名で読み込む。引数を知らない古い版を読み込んだままのタブでも、新旧の部品が混ざらない。

`refresh({ quiet: true })` は既存結果を保って再取得し、正常な更新時に一時読込文で本文を押し下げない。失敗と再試行は隠さない。選択中のscope rootと開いたメニューを差し替えず、スクロールとfocusを保つ。

会議作成は一覧scopeとは独立して `createProjectOptions()` と `createProjectValue()` で保存先を選べる。候補にない保存先は送信せず、`createMeeting(payload, projectCode)` へ明示scopeを渡す。ホストが既存の認可・mutation・詳細readbackを担当する。callback未指定は従来の `mutate` を保つ。作成可否は引き続きホストの `canCreateMeeting` で決まる。

ホストは `createBodyLabel` と `createBodyPlaceholder` で、作成フォームの本文欄の見出しと入力案内を渡せる。送信する値と項目名（`initial_body`）は変えない。未指定または空文字なら従来の「本文（任意）」「会議の本文を入力」を使う。

`summarizeTranscript(transcript: string): string | Promise<string>` を渡した場合だけ、作成フォームに「文字起こしを貼る」欄を追加する。「要約を生成」で原文をホストに渡し、空でない要約を編集可能な本文欄に反映する。本文があれば上書き前に確認し、失敗・取消時は両欄を保持する。保存時は編集後の本文を `initial_body`、空白以外の入力がある場合だけ原文を `transcript` として渡す。生成せずに保存した場合も同じ。

ホストは `loadParticipantNames()` で人物 ID から表示名への対応表を一括取得して渡せる。一覧・詳細・作成画面は同じ取得結果を使い、取得は1画面1回に留める。`participantDisplay(value)` は `{ label, hint }` を返し、名前を確認できない人物は ID を補助表示に留める。手入力の参加者名と保存する参加者 ID は変えない。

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


### これからの共通標準（0.50.12候補）

同じ目的で同じ動きをするものは同じ部品を使う。見た目が似ていても役目が違うものは区別する。業務データ、文言、取得・保存・権限判断はホストが渡す。既存ページの検索・プルダウン・主ボタンの置き換えは今回行わない。以下の明示選択以外は既定の見た目を維持する。ヘッダーの52px化だけは全利用画面へ適用する。世界のようにヘッダーを生成しない画面には影響しない。

これからの検索は `workspaceSearchControl({ input, appearance: 'compact' })`（210×32px、白面、内側1px枠、角7px、文字12.5px、アイコン14px）。入力の名前と検索処理はホストが持つ。ヘッダータブ付きのqueryにも同じ形を適用する。タブなしの既存queryは240×36pxを維持する。

これからの候補選択は `workspaceCombobox({ appearance: 'compact', ... })`、ページの見方は `workspaceTabStrip(root, { appearance: 'header' })`、主操作は `workspaceButton({ variant: 'primary', ... })` の紺を使う。ページごとにCSSを写さず、tokens → workspace-kit.css → ホストのレイアウトCSSの順で読む。主ボタンの色や共通セレクタをホストで上書きしない。

#### ヘッダーの見方タブ

- 役目: 同じページの見方を選ぶ。文言・件数・選択はホストが持つ。
- 見た目: `appearance: 'header'`。52pxの文字タブ、左右14px、間2px、15px/600（選択700）。`.bb-ws-tab-count` は22pxのミント丸、文字11.5px/600。選択中は濃いミント。紺の3px下線はヘッダー下線と底をそろえる。
- 状態・動き: ホストのARIA選択を参照。下線は300ms、`cubic-bezier(.3,1.4,.5,1)`。←→/Home/End、非表示・disabledの除外、描画後のfocus復帰とスクロールは既存controllerを使う。reduced motionでは移動しない。
- 呼出: `workspaceTabStrip(root, { appearance: 'header', memoryKey })`。保持したrootの子を更新したら `update()`、破棄時は `destroy()`。tablist/tab/aria-selectedとclick処理はホストが用意する。
- 禁止: 既存stripへ自動適用、IDや件数の推測、同じ下線の二重描画。

#### 条件チップ

- 役目: かかっている条件と解除操作を並べる。
- 見た目: 24px高、角6px、ミント面、紺12px/500。×は18px、リセットは24pxのアイコン。6px間隔で折り返す。
- 状態・動き: `workspaceConditionChips(document, { items: [{ label, onRemove }], reset, resetLabel })`。`reset` は初期状態と違う時だけホストが渡す。選択状態を内部で推測しない。解除とリセットの後の描画・focusはホストが管理する。
- 禁止: 条件解除でqueryや別の条件を勝手に変える、業務条件を部品へ埋め込む。

#### 丸い選択印

- 役目: 2〜4個の排他的な短い選択肢。
- 見た目: `workspacePills(document, { label, items: [{ value, label, disabled, icon }], value, onChange })`。高さ28px・角999px・間2px、文字12.5px。入力枠内は30px/13px。選択は紺・白文字600、通常はslate/500、hoverはcanvas、disabledはopacity .35。
- 状態・動き: ネイティブbuttonのTab/Enter/Spaceを保つ。`aria-pressed` を使うgroupでありtablistではない。ホストが変更を受け入れた後 `root.update(value)` で反映する。装飾のiconはホストが渡す。
- 禁止: 押しただけで業務状態を確定、4択を超える一覧の代用、disabledの操作実行。

#### コンパクトなプルダウンと候補

- 役目: 単一または複数の候補選択。`workspaceCombobox` の `appearance: 'compact'` を明示する。
- 見た目: trigger28px・角6px（`className: 'is-boxed'` で通常枠、`is-active` で適用中のミント面を明示）、候補32px・角8px、popupはpadding4px・角10px・最小150px幅・最大260px高、通常面は白、hoverはcanvas。複数は15pxの四角いチェックで選択を表す。フォーム内はtrigger32px・候補34px・最小幅200px。
- 状態・動き: 単一は選んだら閉じる。複数は `multiple: true, values, onChange(values, option)` で選んでも閉じない。候補の空値は全解除。140ms ease-out、-6px/scale .98から現れて逆へ消える。閉じ始めにinert/aria-hiddenにし、アニメ完了またはfallbackで隠す。再openは古い終了を取消す。
- 呼出: 短い一覧は `searchable: false, showCount: false, showHints: false`。検索可能・空・上限案内・単複選択・候補icon・右揃え等の既存契約も使える。`update`/`open`/`close`/`destroy`を使う。Arrow/Home/End/Page/Enter/Space（複数）/Esc/Tab、外側クリック、focus復帰は既存制御を保つ。reduced motionは即時。
- 禁止: CSSで開閉だけをまねる、選択を色だけで示す、値を保存先へ直接送る、既存ページへ自動適用。

#### 項目名と操作の2列の小窓

- 役目: 右上の道具から、関連する表示操作をまとめて開く。
- 見た目: `workspaceFilterPopover(document, { trigger, appearance: 'panel', content })`。372px幅、上40px、角14px、padding上下6px。`workspaceControlRow(document, { label, control, tight })` は左92px・右可変、左右16px、通常44px・tight38px。右に操作をそろえる。影は `--bb-shadow-control-panel`。
- 状態・動き: 160ms `--bb-filter-enter-ease`。既存のEsc・外側・終了中inert・focus復帰・reopen取消・destroyを使う。reduced motionは即時。内容の選択・初期化の処理はホストが持つ。
- 禁止: 設定項目や権限の内蔵、画面のDOM監視で移設、下位popupのEscで親まで閉じる。

#### 右から開く入力枠

- 役目: 共通のモーダル内へ道具、札、項目、決定操作を合成する。
- 呼出: `workspaceInputFrame(document, { title, opener, onClose, tools, preview, rows, footer, showTitle })`。返値は `workspaceDetailDrawer` の `dialog/closeButton/setContent/setTitle/open/close/dispose` と、`top/tools/fields/footer` の各Node、`setTools(...nodes)`。閉じるボタンは×アイコン（`workspaceActionIcon(doc, 'close')`、名前「閉じる」）で、ホストの道具と同じ `.bb-ws-input-tools` の最後に入り、32px角・同じ間隔・同じhoverになる。`setTools` は閉じるボタンを外さずにその前の道具だけを差し替える（閉じるボタンのfocusを保つ）。札自身に見出しがある詳細では `showTitle: false` で重複を避ける（読み上げ名は保持）。`workspaceFormRow(document, { label, control, required, top })` をrowsへ渡す。id付きcontrolのlabelを関連付け、必須は※とaria-required、ネイティブ入力にはrequiredを設定する。
- 見た目: 幅600px（viewport以下）、canvasの上部・白い入力面。道具がある時は上部52px、ない時は上部22px。札slot、項目は左96px・右可変・高さ52px、focus-withinで下に紺2px。項目面は6px 28px 24px、下の決定行は14px 28px、主ボタンは紺。影・overlayは入力枠専用トークン。
- 状態・動き: drawer本体のshowModal、Esc、背景クリック、focus trapと戻り、非同期応答で勝手に開かない制御を共有する。入力枠だけ220ms `cubic-bezier(.2,.7,.2,1)` で右端から全面移動する。既存drawerの既定の見た目は変えない。reduced motionでは即時。非同期保存・エラー・必須項目の組合せ・未保存確認はホストの責務。
- 禁止: 保存・権限・業務状態遷移を部品内で判断、応答で再open、画面破棄後のDOM復活。

#### 一覧の札の行

- 役目: ホストの任意のセルを白い札へ並べる。
- 呼出: `workspaceCardRow(document, { key, label, cells, stripe, selected, onSelect, preview, columnGap, selectionAppearance, appearance })`。`stripe` はホストの色またはtoken参照、列定義は親の `--bb-card-columns`。`onSelect(key)` があればnative button、なければ通常Node。セルのNodeをそのまま渡せる。`{ className, content }` のセル記述子は共通cell wrapperへ任意classを追加する。`columnGap` は行だけにpx値で明示し、省略時は通常20px・preview16px。`selectionAppearance: 'soft'` は選択時に枠を使わず、淡い選択面を使う。`appearance: 'compact-panel'` は単一のrich content cell向けに、canvas面・既存5px stripe・8px角・`12px 14px 12px 19px` padding・6px下余白・高さ自動へ切り替える。`appearance: 'busy'` はopacityを0.72にする見た目だけのopt-inで、状態や操作可否は変更しない。いずれも明示opt-inで、通常行やpreviewの既定を変えない。
- 見た目: 最小48px、下3px、角8px、左右16px/22px、列間20px、左に5pxの色帯。hoverは影だけを150msで表示し、selectedは紺2px枠。previewは52px・列間16px・常設の薄い影。
- 状態・動き: `workspaceRowMotion(root)` の `capture()` → ホストが並べ替え/再描画 → `play()`。`data-key` で前後の位置を対応させ、既存行だけを320ms `cubic-bezier(.2,.8,.2,1)` で新位置へ移す。reduced motionは動かさない。`destroy()` で進行中の動きを取り消す。
- 禁止: 業務優先度や表示順の内蔵、重複key、focusできるセル操作をbutton行内へ入れる。複数の操作が要る行は非button行へホストが適切な意味付けを行う。

#### 互換性と検証

既存export/class/必須入力は削除・変更しない。未指定のtab、search、combobox、drawerの見た目と選択契約を保持する。共通tokenの既定色は変更せず、新しい影・slate・動きの値だけ追加する。合成fixtureで見た目・選択・キー・開閉・focus・reduced motionを検証し、npm tarballへ個人情報・ローカル照合資料を混ぜない。


### 議事録の横一覧（0.50.16候補、明示選択）

`createMeetingMinutesUI({ pagePresentation: 'table' })` は既存のHTTP・保存・readback・権限callbackを使い、共通topbar・header tabs・condition chips・combobox・filter popover・card row・row motion・input frameで表示する。省略時は既存表示を保持する。会議メタ情報の編集は追加しない。本文の保存は新版を作り、古い版は読み取り専用。

- `participantIdentities()` は現在の本人を表す既存ID・表示名の候補、`meetingProject(meeting)` は既存project文脈の `{ label, icon, stripe }` を渡す。UIが組織の人物や権限を推測しない。
- 一覧summaryの任意の `current_version_states` は文書ごとの `{ minutes_id, version_id, status: 'pending' | 'confirmed' | 'unknown' }`。既存snapshotから許可確認後に投影し、本文・外部参照・確認者ID・過去版を含めない。複数文書はpending優先、全現行版がconfirmedの時のみconfirmed、不明を確認済みや確認待ちに変換しない。古い応答でversionsも状態もない場合は確認条件を提供しない。
- 日付の見出しを使わず、2桁の日付・曜日・時刻を各行に置く。未登録日時を取り込み日時で偽装せず、日時なしとして表示・範囲選択から区別する。件数と絞り込みは読み込み済みの範囲で計算し、続きありの表示を保持する。
- 一覧APIは任意で `total_count` を返せる。0以上の安全な整数だけを総件数として使い、無い・`null`・負の数・小数・文字列などは不明として扱う。不明のときは、これまでどおり「50+」と続きの注記を出す。古いサーバーやBFFはそのまま動く。
  - 最初の読込・再読込・scopeの変更・検索の切り替えでは、そのときの応答の値で置き換える。「もっと見る」の応答に `total_count` が無ければ前の値を残し、`null` なら不明に戻し、正しい値なら新しい値にする。401・403・404などで一覧を空にしたときは不明に戻す。再試行できる失敗では残す。取り下げで一覧から外した会議の数だけ総件数を減らす。ただし読込済みの件数より小さくしない。
  - 全ページを読み終えたら、読み込んだ件数を総件数とする。続きがあり、総件数が読込済みの件数より少ないときは、応答が矛盾しているので不明として扱う。
  - タブの件数は、続きがあり総件数が分かるとき「すべて」だけ総件数を出す（`141`、`aria-label="141件"`）。おすすめ・自分が出た会議・確認待ちは、読んでいないページの内訳が分からないので `N+`（`N件以上`）のままにする。
  - 下の件数は、続きがあり総件数が分かるときだけ次のように書く。横一覧の `.mp-count` は、絞り込みなしで「全141件（50件を表示中）」、絞り込みありで「18件（全141件のうち50件を読込済み・絞り込みは読込済みの会議が対象）」とする。従来の一覧の `.bb-minutes-sort-note` は「全141件（50件を表示中・絞り込みは読込済みの会議が対象）」と「50件中18件（全141件のうち50件を読込済み・絞り込みは読込済みの会議が対象）」とする。`serverSearch` で検索しているときは「一致した全141件」と書き、注記を「タブや期間などの絞り込みは読込済みの会議が対象」にする。読んでいない分の件数を推測する書き方（「141件中18件」など）はしない。
  - 画面は `meeting-minutes-page.js?capability=total-count-v1` を読み込む。古いタブに残った部品とは別の部品として扱う。
- 未保存本文のX・Escape・「やめる」・版/文書選択は破棄確認を通る。ホストの画面/プロジェクト切替は `requestLeave(action)` がfalseなら中断する。破棄を明示した時だけactionを呼ぶ。保存中は本文と切替を凍結し、readback成功前に保存済みと表示しない。失敗は本文と理由を保持する。
- `workspaceDetailDrawer` / `workspaceInputFrame` の `beforeClose()` がfalseならX・Escape・背景・closeを中止。disposeは画面の清掃として常に実行する。未指定時は従来動作。`workspaceFormRow({ appearance: 'quiet' })` は入力時も細い区切りのみ、`workspaceTopbar({ wrap: true })` は狭い表示でタブと道具を2行にする。
- 作成入力は会議名と保存先を必須にし、参加候補と自由入力を分ける。既存create callbackで保存/readbackした後、現在の表示条件を変えずに、作った会議の詳細を同じ引き出しで開く（表示条件の外にあっても見える）。選択範囲外の作成も既存host readbackを維持する。作成中のボタンは「作成しています…」。

#### 議事録の引き出し（1枚の紙）

- 引き出しの `dialog` は `mp-drawer` と `data-minutes-drawer="detail" | "edit" | "create"` を持つ。画面ごとの見分けにこの属性を使い、`:has()` で中身から推測しない。
- 読む順番は 題名 → 状態 → 日時・参加した人 → 版の行 → 本文 → 決定と未決。版の行は本文の上に置き、古い版ではその行が知らせ（`is-old`）と「最新の版に戻る」になる。下のボタンの段は古い版のときだけ状態の印を出す。「確認」の段は確認済みのときだけ出す。
- 右上は鉛筆・⋯・×を `workspaceInputFrame` の1列（`.bb-ws-input-tools`）に並べる。⋯は「管理番号」（会議・議事録・版のID、まとめてコピー）を開く。引き出しでは本文の下の「識別情報」を出さない。
- 「この会議から」は、題名の下のプロジェクトと「決定と未決」の判断を繰り返さず、記録のある連携だけを並べる。無ければ `hidden`。
- 編集は読んでいた場所が枠つきの入力欄になる（`field-sizing: content`、未対応ブラウザでは固定の高さとスクロール）。やめ方は下の「やめる」1つで、未保存なら既存の破棄確認を通る。
- 作成は題名を上に1つだけ置き、見本の行は出さない。入力欄は `workspaceFormRow({ appearance: 'boxed' })`。
- 引き出しでない2列表示（`pagePresentation` 省略時）は変えない。

横一覧のおすすめは、`recommendGrouping: 'project'` を明示したときだけ、`meetingProject(meeting)` の表示名ごとに `workspaceSettingsSection`（件数バッジ）で括る。群のキーは `project_codes` の先頭、群と群内の順は既存の並び順で最初に現れた順を保つ。プロジェクトが無い・表示名が取れない会議は「未分類」として末尾にまとめる。複数プロジェクトの会議は先頭の群に1回だけ出す。他のタブと未指定時は従来の平らな一覧のまま。

横一覧のおすすめは、参加記録から得た自分のプロジェクトを選択欄へ反映する。ホストの明示選択を維持している間は別の自分条件を重ねず、手動選択とおすすめ復帰は既存のホストcallbackと未保存保護を通す。取得・認可経路は変更しない。

### Anchored surfaces and compact controls (explicit opt-in)

`workspaceAnchoredPopover(document, { anchor, content, label, surface, width,
placement, align, onClose })` creates a **closed**, non-modal dialog surface.
`surface` is `default` (white) or `muted` (the existing segmented surface),
`width` is a numeric CSS pixel width (default 276), `placement` is `bottom`
(default) or `overlap`, and `align` is `start` (default), `center`, or `end`.
The returned controller exposes `element`, `isOpen`, `setContent(content)`,
`open({ focus: true })`, `close({ restoreFocus: true })`, `reposition()`, and
`destroy()`. Content changes never open a closed surface. A destroyed controller
cannot reopen. Hosts own content, close buttons, selection, and asynchronous
requests; they must destroy surfaces when leaving their view or replacing an
anchor. Rendering another representation must not revive an old surface.

The surface clamps to an 8px viewport inset and follows document scrolling and
window resizing. Escape restores the opener; outside pointer dismissal preserves
the clicked control's focus. A surface inside an open native dialog remains in
that dialog's top layer and closes with it. Disabled/disconnected anchors do not
open. Destroy removes listeners, nodes, and its own trigger accessibility state
without overwriting a newer binding. Binding another controller to the same
anchor closes and revokes the previous controller; the last current controller
restores the anchor attributes that predated the first binding. Keyboard focus remains visible, and reduced
motion disables the entrance animation. This primitive has no provider,
organization, authorization, or persistence concepts.

`workspaceDialog({ appearance: 'compact', compactWidth, headerTools })` retains the native
modal contract while opting into a compact surface. `compactWidth` is a positive
pixel maximum; omitted width keeps the existing 440px surface. `headerTools`
accepts nodes before the close button. `workspaceDialogAppearance(dialog, {
appearance: 'compact' | 'confirmation', compactWidth })` applies these shared
classes to a **host-owned** native dialog without changing its lifecycle. The
`confirmation` appearance uses a 520px default maximum, 24px/24px/20px content
padding, a 16px/600 heading, and the shared compact shadow; viewport width still
limits the dialog. Its backdrop uses the existing `--bb-color-dialog-overlay`
token. Its `.bb-ws-actions > .bb-ws-button` actions use 36px height, 16px
horizontal padding, 13px/500 text, and an 88px minimum width. Hosts can add
`.bb-ws-dialog-body` around persistent dialog content to use the shared padding.
Omitting these options preserves existing dialogs. `workspaceHelp` accepts
`content` nodes, `icon` (default `i`), and `placement: 'bottom-end'` for a compact
help control and structured explanatory content. The host owns the explanation.

`workspaceDisclosure(document, { title, help, content, open, onToggle,
appearance: 'compact', headingLevel })` returns a native `<details>` with a
keyboard-operable `<summary>`. `open` defaults to `false`; `onToggle(open)`
reports native open/close changes while the host owns any state that must survive
a rerender. `headingLevel` accepts 2–6 and defaults to 2. `appearance: 'compact'`
opts into compact spacing and heading size; omitting it preserves the existing
presentation.

`workspaceCombobox({ appearance: 'compact', boxed: true, borderless: true,
popupAppearance: 'control-panel', suggested, triggerHeight: 32,
matchTriggerWidth: true, popupWidth, active, popupPlacement: 'viewport',
onSelect })` opts into explicit compact
trigger and popup presentations. `borderless` keeps the trigger edge absent and
uses weight 500 for trigger text; rich content returned by `renderValue` can set
emphasis on a specific part of the value. `suggested` adds a mint surface and decorative sparkle without changing the
chevron, and can be changed through `update({ suggested })`. The decorative
sparkle uses the existing mint token. `popupAppearance: 'control-panel'` uses
the shared 14px control-panel corner and shadow. Existing
selection/search/keyboard/disabled contracts and default presentation remain intact.
`boxed: true` opts into a stable boxed trigger.
Hover/expanded never change its edge; `active` changes only the selected surface
and can be updated with `update({ active })`. The shared chevron does not change
shape. `matchTriggerWidth` makes the popup exactly the trigger width;
`popupWidth` sets a numeric pixel width otherwise. Keyboard focus remains
distinguishable even when hover and expanded edges are stable.
`popupPlacement: 'viewport'` explicitly portals the open popup into the nearest
open native dialog (or `document.body`) and positions it with an 8px inset,
horizontal clamping, vertical flipping, and a height cap when neither side
fits. Inside a dialog, its candidate bounds are the dialog's inner rectangle;
the list scrolls within a capped panel so options remain reachable. It follows
scrolling, viewport changes, and dialog transform animations. While open, the listbox remains in the same document and the
trigger's `aria-controls` still names it, but it is outside `root`; use the
returned `list` or its ID instead of querying inside `root`. Close, dialog
dismissal, and destroy return the popup under root and release listeners.
Unspecified placement retains the existing inline popup DOM and position.
For single-select options, `onChange(value, option)` remains change-only;
optional `onSelect(value, option)` runs on every user selection, including
reselecting the current value. Multi-select keeps its existing `onChange` array
contract.

Options may include `group`; adjacent options with the same group render inside
an accessible group. `renderValue(option)` may return a Node for rich trigger
content only; the accessible name still includes the group's and option's text.
Grouped headers are not options, so active index, arrow keys and selection stay
aligned with the actual options.

`workspaceStatusPill(document, { label, tone, width })` supports `neutral`, `success`,
`warning`, and `danger` using existing semantic tokens. The pill is 22px high;
`width` is an optional numeric pixel width for fixed-width status columns.
`workspaceCheckbox(document,
{ label, checked, indeterminate, disabled, onChange })` returns a native checkbox;
`onChange(checked, indeterminate, input)` leaves selection ownership with the
host. `workspaceSelectionBar(document, { count, actions, onDismiss, announce })`
creates a navy selection surface with a mint primary action. Action nodes and
callbacks remain host-owned and the host places the bar. Its count is not a live
region by default; pass `announce: true` only when no other selection live region
announces it. `workspaceInlineNotice(document, { text, tone, icon, action,
onDismiss })` provides a white success or soft-danger notice. Text wraps when
needed so full error details remain visible. `workspaceCardRowSkeleton(document,
{ cells, stripe, columnGap })` creates aria-hidden placeholder cells on the same
row grid. Each cell may be a width string or `{ width, height }`; skeleton motion
stops for reduced-motion preferences.

`workspaceSelectionRow({ label, checked, disabled, leading, trailing, color,
onChange })` returns `{ root, control, update({ checked, disabled }), destroy }`.
The `control` is a named checkbox button with native Space/Enter activation.
`leading` is decorative/content before the label; `trailing` is a **sibling** slot
for status or an independent retry button, never a nested button. `color` is a
host-supplied CSS color/token for the check; it carries no business meaning.
`workspaceSwitch({ label, checked, disabled, onChange })` returns the same
controller shape, with `root === control` and `role=switch`. Both notify the
host of a changed boolean immediately; hosts retain request, rollback and save
ownership, and synchronize state with `update`. Destroy detaches activation.

Compact dialog action buttons composed under `.bb-ws-actions` use 34px height,
14px horizontal padding and 13px text. Hosts supply actions/content, rather than
overriding shared button presentation. Structured help consumes the first Escape
only while its explanation is visible; the next Escape reaches the native modal.
Popup positioning uses untransformed layout dimensions so entrance animation
cannot invalidate viewport clamping. Explicit combobox `popupWidth` opts out of
the legacy 150px minimum; `matchTriggerWidth` takes precedence when both are set.
`workspaceActionIcon` also supports the business-neutral `lock`, `clock`, `users`,
`calendar`, `share`, `folder`, `close`, and `sparkles` symbols; icon meaning and
accessible names remain with the owning controls.

Explanation Escape priority is owned by the containing `workspaceDialog`:
a capture handler looks up only help nodes still present in that dialog, and
dismisses a currently visible explanation before the native modal or a nested
choice receives that key. The same key cannot dismiss two layers. Help keeps an
explicit Escape dismissal while either pointer hover or focus remains inside;
moving the mouse alone cannot revive a focused explanation. Both pointer and
focus must leave before a new automatic interaction can show it; clicking is an
explicit reopen. The dialog removes its capture listener during close/dispose;
help keeps only node-local listeners and a weak lookup, with no document/window
listener or persistent subscription to detached content.

Anchored surfaces accept `padding: 'none'` for host content that already owns its
internal spacing. This adds an explicit flush class; omitted padding retains the
white surface's 14px/8px/8px spacing or the muted surface's 16px bottom spacing.
Explanation dismissal uses received mouseenter/mouseleave state and actual focus
containment, not CSS `matches(':hover,:focus-within')`, which can disagree with
computed tooltip visibility during native pointer sequences.

`workspaceAnchoredPopover({ anchor, positionAnchor })` can measure a separate
layout node (for example a containing cell) without changing the trigger's
ARIA, outside-click behavior, or focus restoration. `positionAnchor` defaults to
`anchor`. Both must remain connected; removing either closes the surface and
prevents reopening until they are connected again. Placement/alignment/clamping
are otherwise unchanged.

`workspaceButton({ variant: 'icon', attrs: { 'aria-label': name } })` explicitly
opts into a 32px square icon control with zero padding, 16px decorative SVG and a
stable inset 1px edge. Hover/expanded change only surface/foreground, including
inside `workspaceTopbar`. Hosts supply the accessible name and icon node; button
activation/disabled and default button variants are unchanged.

### Compact list proportions and empty state (explicit opt-in)

`workspaceProgressBar(document, { segments, label })` paints one 6px-high,
3px-radius segmented bar. Each segment is `{ value, tone }`, with a finite,
nonnegative numeric value and tone `done`, `remaining`, or `review`. Existing
action, mint (55% opacity), and review tokens supply the colors. Review segments
always appear at the right end; the input array is not modified. Values must be
confirmed by the host. Invalid or unknown quantities throw `TypeError`; a zero
or overflowing total throws `RangeError`. Hosts render their empty/unknown
message instead of passing unknown quantities as zero. The component does not
infer totals, completion, business state, or loading state. `label` gives the
SVG an image role and accessible name; without it the bar is decorative and the
host supplies the textual counts.

`workspaceEmptyState(document, { text, icon, action })` composes a 48px mint
icon circle, host-supplied text, and optional host-owned action node. The icon
defaults to the shared folder symbol. This does not change
`workspaceDetailEmpty`, and the host owns placement, state, copy, and actions.

`workspaceStatusPill({ appearance: 'compact' })` explicitly uses 20px height,
11px text, and 8px horizontal padding; the default remains 22px. Header tab
counts may explicitly use `.bb-ws-tab-count.is-zero` to keep their number visible
with muted text and no circular fill, including on a selected tab. Hosts own the
counts and add this class only for confirmed zero values.

`workspaceFormRow({ appearance: 'stacked' })` places the existing associated
label above its input with a 6px gap. Inputs use the existing canvas surface,
36px height, 12px horizontal padding, 7px radius, and no edge or underline.
Textareas use an 84px minimum height and 8px vertical padding. Focus changes
the surface to the existing accent-soft token, with no thick edge. The required
mark, native required state, input identity, handlers, and label association
remain unchanged. Hosts may append a `small` help node under the control. The
default horizontal and opt-in quiet appearances are unchanged.

`workspaceActionIcon(document, 'copy')` supplies a decorative copy glyph. The
host owns its containing button, accessible name, clipboard operation, and
success or failure announcement.

### Project detail composition (explicit opt-in)

`createGraphProjectsView({ detailPresentation: 'tabs', projectWorkspace })`
opts into a compact project reading surface while retaining the existing read,
correction, permissions, retry, and readback contracts. Unspecified presentation
keeps the current personal/legacy layout. The host owns its title breadcrumb.
`projectWorkspace` accepts:

- `hostTabs: [{ id, label, render({ document, project, detail, context, activeTab, actions }) }]`:
  unique, named tab IDs are inserted between overview and graph. Only the active
  host tab renders; the host owns any requests and caching. The return value
  can be a Node or `{ root: Node, destroy() }`; the latter is released before
  replacing its content, leaving the tab, or destroying the workspace.
  `actions.setTab(id)` switches tabs and `actions.selectEntity(id)` selects an
  existing/authorized record in the graph. Reserved or invalid IDs are ignored.
- `renderTabTools(context)`: returns host-owned action nodes beside the shared
  tab strip. Settings availability, favorite state, and permissions stay in the
  host. The graph tab can omit settings while keeping its favorite control.
- `overview: { renderNext(context), renderConnections(context), getStripe(project),
  stripe, onOpenFoundation(id), onCopyId(id, button) }`: optional content and
  navigation for the next-event box, connections, project color, foundation,
  and clipboard result announcement. No slot may infer missing counts or
  authority. The next box uses `.bb-project-overview-next`, `-next-item`,
  `-caption`, `-next-date`, `-next-title`, and `-link`; connection rows use
  `.bb-project-overview-connections-row`. Their visual rules belong to OSS.
- `onTabChange(id)`: receives the current tab after redraws; context updates keep
  the selected tab. While graph is active, context updates do not remount it.

During incremental adoption, existing material evidence, source state, and
internal list entries remain available below the overview; they must not be
removed before their replacement preserves the same information. An empty
checks array remains unknown. Only an explicitly successful `checksState` from
an already authorized host projection establishes confirmed zero checks.

`workspaceSummaryCard({ content, aside, stripe, label })` composes a paper summary
with a 5px stripe, 8px radius, and optional 1.9:1 supporting column; on narrow
screens it stacks. It performs no business inference. `workspaceAvatar({ name,
initial })` provides a decorative 22px initial. `workspaceIdentityChip({ name,
detail, onClick, label, initial })` composes the avatar, visible name and role
text into a 40px minimum-height rounded navigation control. The host owns its
activation and accessible name; neither part assigns identity or permissions.

`workspaceViewMotion(root, { direction: 'forward' | 'back' })` is an explicit
route entrance: 24px horizontal travel, 280ms forward/240ms back. The route calls
it once after mounting; data refreshes must not replay it. It returns the Web
Animation or null and skips motion when reduced motion is requested or the
Animation API is unavailable. It does not change routing, focus, or history.

For the same project, the tabbed Graph composition retains its workspace instance
across host-only redraws, including favorites and global context loading. Host
controls refresh without remounting an active graph or replacing its selected
record. A fresh authorized detail payload restores only same-project tab,
selection, graph filters, camera and eligible visual focus/reveal state;
changing projects resets them. The private
composition helpers `getViewState`, `initialViewState`, and `refreshHost` do not
start a new project read or change authorization. Default personal presentation
keeps its existing redraw behavior. `workspaceActionIcon('star')` provides a
shared decorative favorite glyph; favorite state and persistence remain host-owned.
The tabbed opt-in may pass `visualTheme.preserveSelectedTypeColor: true` to keep the existing type/base color while selected; without the flag, personal/default Graph keeps its selected color. This adds no colors and changes neither size nor highlighting.
The same opt-in may pass `visualTheme.preserveRootLabel: true` to retain the known `rootId` label/forceLabel only; node sets, edges, colors and default behavior remain unchanged.

`mountProjectGraph(container, { layout: 'project-detail', rootId, visualTheme })` is an
explicit Sigma presentation: a fixed 760×540 frame, root at (380,250), and
input-order peers at alternating radii 140/190 (horizontal factor 1.12).
Adding an authorized node recomputes this layout without changing graph
membership or inventing edges. It uses real Sigma circles/straight edges and
Canvas label hooks: root/peer/selected radii 17/8/10, type colors, paper 3px or
selected action 2.5px outline, root label 13px/700 and peer label 11.5px/500
(selected/hover 700). A selected peer dims every other peer to opacity .16,
including any peer connected to it; the root stays opaque. Edges incident to the
selection stay emphasized, while other/filtered edges have opacity .16. Labels keep
the supplied full names in native controls/title while shortening painted text.
PC geometry scales with the frame. Only a viewport at most 760px uses readable
minimum node/font/outline sizes and available-space ellipsis; coordinates still
fit the same frame. The existing personal/default renderer is unchanged.

Explicit tab activation, including clicking the already-active graph tab, resets
selection to root, filters to empty and zoom to one;
an overview person jump selects that person with empty filters/zoom one. Both
reveal peers over 500ms with 80ms plus peer-rank×28ms delay; edges use their
actual endpoint peer rank×28ms. Readback after entry adds a node-only 500ms
pop without entry delay; its newly returned edges appear immediately, matching
the reference node-only is-pop behavior. An unfinished entry reveal still
resumes its existing edge timings. Reduced motion shows the final state immediately. Background
refreshes and readback keep camera, selection, keyboard focus and unfinished
reveal phase rather than replaying entry. Zoom buttons use .2 steps in .7–1.8
about the root, while retaining existing camera/pan interaction. Real nodes have
native keyboard controls with mint 4px focus outlines and existing select
actions; the root fallback is excluded from focus/ARIA only while these controls
are mounted and restored on disposal. `getRevealState()`/`revealState` carry
visual timing for still-present canonical IDs, never record data or new reads.

The tabbed composition may receive
`recordNavigation.resolveProjectRecordId(projectId)`. A host returns only the
already-authorized canonical identity of that selected project or null. Only
that explicit identity is represented by the existing UI root: read counterparts
do not add a duplicate root dot, UI edge `source`/`target` and counterpart
selection point at the UI root, and audit endpoints prefer original
`fromId`/`toId`. Raw fetched records, edge IDs, endpoints, digests and provenance
are retained. Initial node/edge ID sets are unchanged; a null result, another
canonical ID, matching names or section membership never imply an identity or
an edge. Without the callback, personal/default projection is unchanged. This
does not change server responses, acquisition or authorization.

### Project settings composition (explicit opt-in)

`createGraphProjectsView({ settings })` exposes `openSettings(opener)`,
`closeSettings(options)`, and `renderSettings()` while retaining the Graph
correction client and scope. `openSettings` uses `workspaceInputFrame` and
refreshes its contents in place; it does not open a second editor dialog.
The shared frame owns basic information, its inline correction, existing
personal participation editing when allowed, and change history. Existing
host read-only/source notes and technical record details remain available.
No archive flag adds or removes Graph editing permissions: existing
`canCorrect` and `correctionScope` remain authoritative.

The host may supply `renderConnections`, `renderOrganization`, `renderArchive`,
and `renderIdentity` under `settings`. Each receives `{ document, project,
detail, projectId, actions: { refreshSettings, closeSettings } }` and returns a
Node or `{ root, update(context), destroy(), beforeClose() }`. A same-project
refresh updates the retained slot so an inline connection draft is not lost.
Changing projects, closing the drawer, or destroying the view releases slots.
`onOpenChange(open)` synchronizes host controls. The host retains connection
and archive capabilities, requests, conflicts, and readback; OSS does not
invent authority or infer mutation success. A slot's `beforeClose()` or the
settings-level `beforeClose()` may return false while saving. Navigation closes
immediately without canceling the authorized request or reopening the drawer
when it later resolves. Basic editing uses the existing correction reason,
digest conflict, draft retention, and verified save/readback behavior.

`correction.render(document, { appearance: 'inline', showHeading: false })`
explicitly selects quiet `workspaceFormRow` fields and places cancel/save in
the same section. The default form appearance stays unchanged. Approved edit
operations use 編集/キャンセル/変更履歴 in shared Graph screens; stored correction
kinds, provenance, reasons, and judgment correction/cancellation semantics are
not rewritten. `workspaceFormRow({ labelFor })` can label an actual nested
control while a composite field contains help/preview nodes.
`workspaceInputFrame({ showFooter: false })` hides only the empty footer;
Escape, backdrop, close, focus return, and motion stay with the shared frame.
`workspaceSettingsSection({ title, count, action, content })` supplies the
section heading and content surface without assigning edit capabilities.
`countAppearance: 'badge'` shows a supplied positive count as a compact
`workspaceStatusPill`; omitted keeps the quiet `n件` text.

The shared `.bb-project-work-*` composition classes style supplied work data
with existing card rows, status pills, segmented progress and date/owner cells.
The work table header uses an action-token divider; its legend children are ordered done/remaining/review, with decorative action/mint/review swatches and ink text matching the same progress segments.
Hosts own scope, counts and cancellation meaning. Mobile rows retain owner,
due and update values while stacking. `workspacePills({ appearance:
'record-types', items: [{ value, label, count, color }] })` adds optional supplied
dots and supplied counts; undefined counts remain absent. In the project detail record index, positive counts mean records retrieved into this index, not source totals. Zero is shown only when absence/completeness is explicit; unknown zero stays absent. The group exposes that count meaning in its accessible description and tooltip. Source completeness is tracked independently, so a positive index count never removes the total-unknown caption.
`workspaceDotPill({ label, color })` is a decorative category label.
`workspaceSearchControl({ appearance: 'compact', width })` may override its
width with a positive numeric pixel value; existing defaults stay unchanged.

A settings opener may be a Node or a supplier `() => currentTrigger`. Hosts that
recreate tool buttons on background updates pass a supplier, so closing returns
focus to the current control. Same-detail background refreshes retain the field
DOM; a required detail/form refresh restores a retained input's focus and caret.
`correction.revision` records explicit correction redraws without treating draft
keystrokes as a request to rebuild fields. Forced view disposal bypasses saving
close guards, releases each live slot, and removes the dialog.

`.bb-ws-focus-only` keeps a supplementary keyboard action visually clipped until
`:focus-visible` while retaining it in the accessibility tree and keyboard order.
Its owner provides the name, action, and focused placement.

### 世界ビューの計測用カスタムプロパティ

世界ビューでは、集約ボタンが操作パネルに重ならないよう、実測した下端からの距離を `--bb-world-agent-cluster-bottom` に px で渡す。
