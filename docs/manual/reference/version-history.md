# バージョン履歴

このページでは、公開マニュアルと公開packageに関係する履歴を記録します。実装済み・`develop`・計画中の境界は[現在の状態](/guide/status)を優先してください。

## 次期版（未公開）の破壊的変更

次期版では、Slack の文字起こしファイルを処理する公開モジュールを撤去します。公開済みの 0.52.34〜0.52.41 には変更ありません。議事録の作成は、Slack チャンネルに参加している Orca Bot に直接依頼してください。

## 0.52.73 candidate — npm公開前

4 件の変更が公開に含まれます（#1735・#1738・#1739・#1736）。**互換性の無い変更があります**（#1735）。公開 export の入口（`package.json` の `exports`）・依存・保存キー・API の経路は変わりませんが、`run-receipt` と `indexer` の入口は、既定の動きと型が変わり、関数が 1 つずつ増えます。配布物には `scripts/css-ratchet/` の 6 ファイルが増えます。

### 互換性の無い変更（#1735）

組み込みだった検索の言い換えと、実行記録の送り元の一部を、使う側の設定から渡す形にしました。組み込みの値に頼っている利用側は、**版を上げる前に**、このパッケージを読み込むすべてのプロセスの環境変数に次の 2 つを設定してください。

- **検索の言い換え: `BRAINBASE_TERM_EQUIVALENTS`**。組み込みの言い換えは無くなり、既定は空です。設定しない時、別の書き方での検索は、その書き方が項目自身の別名に登録されている場合だけ見つかります。値は、語と、一緒に探す書き方の一覧を組にした JSON です（例: `{"sampleco":["サンプル社"],"サンプル社":["sampleco"]}`）。言い換えは一方向なので、両方向で探す時はそれぞれを書きます。読み込み時に 1 回だけ読むため、変えた後はプロセスの再起動が要ります。形の誤り、空の語、正規化すると同じになる語の重複があると、読み込み時に例外で止まります。
- **実行記録の送り元: `BRAINBASE_RUN_RECEIPT_SOURCE_TYPES`**。既定で受け付ける `source.type` から 1 つを外しました。残りの既定の値は、設定なしで今までどおり使えます。外した送り元の記録は、設定しない時、`normalizeRunReceipt` が `unsupported_source_type` で拒否します。値はカンマ区切りの名前で、既定に足されます（例: `sample_runner,other_runner`）。名前は英小文字で始まる、英小文字・数字・`_` の 64 文字以内です。`normalizeRunReceipt` を呼ぶたびに読み、合わない名前があるとそこで例外になります。
- **型**: `RunReceiptSourceType` はほかの文字列も受け付けます。すべての値を `switch` で場合分けしている利用側は、`default` が要ります。
- 設定を読む関数 `readTermEquivalents`（`@unson/brainbase-mcp/indexer`）と `readSourceTypes`（`@unson/brainbase-mcp/run-receipt`）が増えました。

2 つとも設定しなくても、パッケージは起動します。変わるのは、組み込みの値に頼っていた検索と実行記録だけです。

### そのほかの変更

- **開き直した下書きで、最初に選ばれる保存方法が変わります**（#1738）。保存方法の値も正本 ID も無い下書きは、これまで「既存の正本候補を再利用」が選ばれていましたが、「別の正本項目として作成」になります。最初の選択を比べている利用側は直しが必要です。
- **`create_task` と `update_task` の結果に項目が増えることがあります**（#1739）。足りない項目があれば `missing_fields`、使われなかった項目があれば `unused_fields` が付きます。無い時は付きません。結果の形を厳しく比べている利用側は、受け付けるか確かめてください。
- #1738: 保存した知識の下書きを開き直した時、保存方法を保つようにしました。下書きに保存方法の値（`create`・`reuse`）があれば、それを選びます。値が無い時は、正本 ID（`canonical_id`）があれば「既存の正本候補を再利用」、無ければ「別の正本項目として作成」を選びます。AIの提案を見ている時、「自分で書く」で新しく書き始めた時、保存が途中で止まった時の選択は変わりません。下書きの API に保存方法を保存する変更は含みません。
- #1738: 保存方法の丸いボタンが欄の幅いっぱいに広がり、狭い幅でラベルが折り返す表示崩れを直しました（`ui/outcome-knowledge.css`）。丸いボタンは左端に置かれ、ラベルがすぐ右に続きます。
- #1739: MCP の `update_task` に、待ち先の人の ID を渡す任意の項目 `waiting_on_person_id` を足しました。文字列を渡すとタスクの API へ送り、`null` を渡すと待ち先を消すよう送ります。空の文字はエラーになります。この項目を受け付けない API につないでいる時は、API のエラーをそのまま返します。
- #1739: `create_task` は、`requester_person_id` か `assignee` を渡さなかった時、タスクを作成したうえで、渡されなかった項目の名前を `missing_fields` で返します。値を推測して埋めることはしません。
- #1739: `update_task` と、人・サービス向けの `create_task` は、定義に無い項目を渡された時、その名前だけを `unused_fields` で返します。これまでは何も知らせずに無視していました。値は返しません。
- #1736: CSS の差分を調べる検査器（`scripts/css-ratchet/`）を配布物に入れました。版を固定した配布物から取り出し、CI で `check.mjs` を呼べます。検査器が使う部品は同梱の `npm-shrinkwrap.json` で別に入れる形で、パッケージの `dependencies` には足していません。
- #1735: 判断の仕様の文書とコードのコメントで、例を一般の言い方にそろえました。文書の文字が変わったため、`contracts/judgment-dag/` の `digest.json` と `source-lock.json` にある照合の値も変わります。この値を固定して比べている利用側は、更新が要ります。

## 0.52.72 candidate — npm公開前

4 件の変更が公開に含まれます（#1723・#1725・#1726・#1722）。0.52.71 は npm に公開していないため、0.52.70 の後の変更をすべてこの版に入れます。公開 export の一覧・CSS・保存キー・API の経路は変わりません。ただし、`ui/` のファイルを 1 つずつ列挙して自前で配信しているホストは、下記の `ui/knowledge-draft-authoring.js` を配信対象へ足す必要があります。

- **知識の画面を自前で配信している利用側は、配信するファイルの追加が要ります**（#1723）。配布物に `ui/knowledge-draft-authoring.js` が増えました。`ui/outcome-knowledge.js` がこのファイルを必ず読み込むため、配信していないと知識の画面全体が読み込めません。`ui/` をまとめて配信している利用側は対応不要です。同梱のローカル Web ホストは知識の画面を配信していないため、変更はありません。
- **画面の既定の表示が変わります**（#1723）。設定をしなくても「自分で書く」ボタンが出ます。保存した下書きを開き直した時の見出しと説明は「下書きの続き」に替わり、適用範囲の欄には「適用範囲を選択」が増えます（#1725）。開き直した下書きでは「入力欄へ反映済み」ボタンが出なくなります（#1726）。ボタンの並びや数、これらの文言を比べている利用側は直しが必要です。
- **適用範囲と判断権限が空の下書きが送られるようになります**（#1725）。「下書き保存」は、この 2 つを選ばなくても押せます。適用範囲が空の時は `applicability.scope` を空の文字で送ります。利用側の `serializeCandidate` に渡す値では、適用範囲は空の文字になり、判断権限が空なら `decision_domain` の項目がありません。下書きの API や `serializeCandidate` でこれらを必須にしている利用側は、受け付けるか確かめてください。
- #1723: 知識の登録画面に「自分で書く」ボタンを足しました。「AIで整理」の隣にあり、AIを呼ばずに種別・タイトル・要旨の欄を開きます。入力した本文と出典は残り、タイトルと要旨は空から始まり、保存方法は「別の正本項目として作成」が選ばれた状態になります。保存中や、保存が途中で止まっている間は押せません。controller には同じ動きの `startManualDraft` が増えました。`renderDraftCapture` を直接呼ぶ利用側では、`onManual` を渡すまでボタンは押せない状態で出ます。
- #1723: 下書きの種別を絞る任意の設定 `draftKinds` を、知識の画面（`createKnowledgeOutcomeController`）に足しました（例: `draftKinds: ['decision', 'procedure']`）。選べる値は `fact`・`decision`・`principle`・`procedure`・`term`・`policy` です。渡さない時、空の時、知らない値だけの時は、今までどおり 6 種類すべてを出します。1 種類だけの時は、最初から選んだ状態にします。保存した下書きの種別が一覧に無い時は、別の種別へ替えずに、そのまま残して出します。AIが提案した種別が一覧に無い時は残さず、選べる種別が 1 つならそれを選んで知らせ、2 つ以上なら選び直すよう案内します（#1725）。画面の選択肢を絞る設定で、API 側の検証は変わりません。
- #1723: AIがつながっていない時（API が `knowledge_capture_proposal_unavailable` を返した時）は、「AIの整理は今使えません。自分で書いて登録できます。」と出し、再試行のボタンは出しません。ほかの失敗では、今までどおり再試行できます。
- #1725: 知識の下書きを、適用範囲と判断権限を選ばなくても保存できるようにしました。種別・タイトル・要旨は引き続き必須です。「確認して正本へ保存」には、今までどおり適用範囲と判断権限が要ります。足りない時は、API を呼ばずに、足りない欄の名前を画面で知らせます。利用側が `resolveDecisionDomain` を渡している時は、画面で判断権限を選ばなくても進めます。止まった保存の「保存を続ける」は変わりません。
- #1726: 保存した下書きを開き直した時、適用範囲が空に戻らないようにしました。`scope` が無い時は、下書きの API が返す `applicability.scope` を読みます。このため、開き直してそのまま保存しても、保存済みの適用範囲は消えません。利用者が自分で「適用範囲を選択」に戻した時と、もともと空の時は、空のまま保存します。開き直した下書きでは、AIの提案を欄へ入れるボタン（「入力欄へ反映済み」）を出しません。AIの提案を見ている時の表示は変わりません。
- #1722: `@unson/brainbase-mcp/ontology-release-trust` に、オントロジーを直前の公開版へ戻す変更かを判定する関数 `evaluatePreviousReleaseRollback` と、変更してよいファイルの一覧 `ROLLBACK_ALLOWED_FILES` を足しました。署名を確かめられる直前の公開版へ戻す変更だけを許し、ほかは拒否します。判定だけを行う関数で、ファイルの読み書きはしません。既存の関数と CLI の動きは変わりません。

## 0.52.71 — npm未公開

0.52.71 は npm に公開していません。公開前の試験が失敗したため、この版は飛ばします。入れる予定だった変更（#1723・#1722）は 0.52.72 に含まれます。

## 0.52.70 candidate — npm公開前

5 件の変更が公開に含まれます（#1708・#1711・#1712・#1720・#1701）。0.52.69 は npm に公開していないため、0.52.68 の後の変更をすべてこの版に入れます。URL・公開 export・配布ファイルの一覧・保存キーは変わりません。

- **画面の既定の文言が変わります**（#1712。登録案を作る画面の説明文と、本文の欄の補足）。この文言そのものを比べている利用側は直しが必要です。
- **知識の下書きで新しく入れた「資料種別」も保存されるようになります**（#1708）。下書きの保存で送る `source_pointer` に `kind` が付きます（例: `{"uri":"…","kind":"document"}`）。これまでは、入力しても保存の時に落ちていました。種別を入れない下書きで送る値は変わりません。`source_pointer` の形を厳しく確かめている利用側は、`kind` を受け付けるか確かめてください。
- #1708: 出典つきの下書きを開き直すと参照先の欄に `[object Object]` と出て、そのまま保存すると出典が壊れた形で送られる不具合を直しました。触っていない出典は元の値のまま送り、書き換えた項目だけを変えます。出典が複数ある下書きは、1件ずつ欄を出します。入れ子で壊れて保存された出典は、開くと正しい参照先が出て、保存すると正しい形に戻ります。読み取れない形は値を残し、画面で知らせます。画面は、利用者が開いて保存した下書きだけを直します。
- #1711: 知識の下書きの保存が競合して最新版を読み直した時、最新版の出典が画面に出ない不具合を直しました。「確認して正本へ保存」と「下書き保存」のどちらの競合でも、最新版の本文と出典、保持中の本文と出典を並べて出します。保存すると最新版の出典が置き換わる時や消える時は、それを知らせます。ボタン、操作の順番、送る値は変わりません。
- #1712: 登録案を作る画面の説明を、実際の動きに合わせました。「AIで整理」が読むのは入力した本文だけなので、「許可資料から提案を作る」という案内をやめました。出典が入っている時だけ「AIは本文だけを読みます。出典は下書きに残ります。」と出します。送る値と操作は変わりません。
- #1720: 詳細の引き出しで先頭の項目へスクロールした時、上に固定した閉じる帯の下へ項目が隠れる不具合を直しました。帯の高さ（44px）の分を空けます。高さは、新しい CSS 変数 `--bb-ws-detail-closebar-height`（`ui/brainbase-tokens.css`）で決めます。この変数が無い古い `brainbase-tokens.css` では、既存の `--bb-toolbar-height` を使います。
- #1701: 公開物の注記と `SECURITY.md` にあった固有の名前を、一般的な例に替えました。実行されるコードは変わりません。

## 0.52.69 — npm未公開

0.52.69 は npm に公開していません。公開前の試験が失敗したため、この版は飛ばします。入れる予定だった変更（#1708・#1701）は 0.52.70 に含まれます。

## 0.52.68 candidate — npm公開前

3 件の変更が公開に含まれます（#1687・#1697・#1699）。URL・公開 export・保存キーは変わりません。

- **画面の既定の文言が変わります**（プロジェクト画面のボタン「情報と関係で見る」→「会社の正本で見る」）。このボタンの文字そのものを比べている利用側は直しが必要です。
- **止まった保存の再開には、API 側の対応が要ります**（#1699）。下書きの取得で、保存中の状態（`status=saving`）と、保存に使ったキー（`save_idempotency_key`）・分野（`save_decision_domain`）・版（`revision`）を返し、同じキーでの保存の再送を受け付ける必要があります。組織版では Unson-LLC/brainbase-organization#3368 が前提です。これらが返らない `saving` の下書きでは、画面は保存を送らず、読み直しを案内します。
- #1687: 議事録の詳細（`createMeetingMinutesUI`）に任意オプション `readingLayout` と、後から渡す `setReadingLayout` を足しました。利用側が渡したときだけ、抜き出し付きの「議事録／文字起こし」の2タブで表示します。渡さないときの表示は変わりません。使う利用側は `ui/meeting-minutes/reading-layout.js` を配信してください。配信していないときは、警告を出して今までの詳細を表示します。
- #1697: プロジェクト画面で、利用側が `onOpenGraph` を渡したときに出るボタンを「会社の正本で見る」へ替えました。押したときの動き、オプション名、CSS クラスは変わりません。
- #1699（元 #1698）: 知識の下書きの保存が途中で止まったとき、画面を読み直した後でも最後まで保存できるようにしました。`saving` の下書きを開くと編集を止め、ボタンを「保存を続ける」1つに替えます。押すと、更新は送らず、保存済みのキー・版・分野で保存だけを送り、成功後に正本を読み戻します。普通の下書きの操作は変わりません。

## 0.52.67 candidate — npm公開前

1 件の変更が公開に含まれます（#1695。元の変更は #1688・#1689・#1691）。URL・公開 export・保存キーは変わりません。

- **画面の既定の文言が変わります**（「情報と関係」→「会社の正本」、人物詳細の 0 件の文言）。この文言そのものを比べている利用側は直しが必要です。URL・公開 export・保存キーは変わりません。
- #1695（元 #1688）: ローカル Web の画面名「情報と関係」を「会社の正本」へ替えました。左メニュー、見出し、一覧へ戻るボタン、ほかの画面からの案内、`brainbase web:serve` の起動時の案内が対象です。URL は `#graph` のままです。プロジェクト画面で、利用側が `onOpenGraph` を渡したときに出るボタン「情報と関係で見る」は、この版では変わりません。
- #1695（元 #1688）: 世界の画面で「世界の見方」を開いている間は、同じ左下にある「世界のいま」を隠します。閉じると、開いていた形・たたんでいた形のまま戻ります。
- #1695（元 #1689）: 人物詳細で、関わるプロジェクトをすべて読めて 0 件だったときの文言を「あなたが見られる範囲に、関わるプロジェクトの記録はありません。」へ替えました。一部を読めなかったときの文言は変わりません。
- #1695（元 #1691）: 人と会社の画面（`createPeopleAndCompaniesView`）に任意オプション `personProjectLabel` を足しました。人の一覧に出すプロジェクトの呼び方（列の見出しと各行）を差し替えられます。渡さないとき・空白のときは、これまでの文言のままです。会社の行と人物詳細の見出しには影響しません。

## 0.52.66 candidate — npm公開前

3 件の変更が公開に含まれます（#1686・#1692・#1694）。後方互換で、利用者操作は不要です。

- #1686: 議事録画面の共通 UI（`ui/meeting-minutes-page.js`・`ui/meeting-minutes-page.css`・`ui/workspace-kit.js`）で、続きの会議がある間の件数表示を整えました。読み込んだ件数が 0 のときは数字を出さず「読み込んだ分には 0 件、続きあり」と読み上げ、1 件以上なら「N+」、すべて読み込んだ後は正確な数を出します。今週・先週は、それより古い日時の会議が読み込まれて初めて確定とし、日時なしの会議は根拠にしません。サーバー検索中は下限値のままです。総件数が分かっているときの「すべて」の件数は正確なままです。件数の置き場所は 2 桁と「+」の幅を確保し、読み込み完了でタブや期間の位置が動きません。`workspaceTabStrip` は、最初の選択と選択が変わったときだけタブ列を横にスクロールし、390px の画面でも選択中の「すべて」タブが全部見えます。ページ自体は縦にスクロールせず、同じ選択の再描画では手で動かしたタブ列の位置を保ちます。新規ファイルの追加はなく、既存の公開 export は維持しています。
- #1692: グラフ保守の計画（`src/graph-maintenance-engine.ts` の `applyGraphOperations` / `buildGraphPlan`）で、同一組織の会社（org）から計画のプロジェクトへの `related_to` と、計画のプロジェクトから同一組織の別プロジェクトの App への `depends_on` を `upsert_edge` で張れるようにしました。どちらも Ontology 2.2.0 に既にある関係で、Ontology は変更せず、後方互換です。逆向き・他の rel_type・別組織の参照・退役済みの端点はこれまでどおり拒否します。
- #1694: 依存パッケージ `js-yaml` を 4.3.2 から 4.3.3 へ上げ（`package-lock.json` のみ、`^4.1.1` の範囲内のパッチ更新）、`npm audit --omit=dev` で報告されていた high の脆弱性 1 件（GHSA-2xrw-5p2q-h55j）を解消しました。実行コードの変更はなく、利用者操作は不要です。

## 0.52.65 candidate — npm公開前

2 件の変更が公開に含まれます（#1681・#1685）。後方互換で、利用者操作は不要です。

- #1685: MCP タスク作成ツール `create_task`（人向けおよびエージェント向け、`src/tools/task-tools.ts`）に、任意の依頼者 ID `requester_person_id`（`per_` 始まり）を追加しました。省略時はリクエスト本文へ含めず、形式不正な値は API 呼び出し前に拒否します。既存の入力契約（`execution_mode` を含む）は維持しています。
- #1681: 議事録画面の共通 UI（`ui/meeting-minutes.js`・`ui/meeting-minutes-page.js`・`ui/meeting-minutes/detail-view.js`）で、一覧 API の任意フィールド `total_count`（0 以上の安全な整数）から総件数を表示できるようにしました。続きがある間も「すべて」タブと件数表示（`.mp-count`・`.bb-minutes-sort-note`）に総件数を出し、未返却・`null`・不正値・読込済み件数未満の矛盾値は従来どおり「50+」と続きの注記へ戻します。取り下げ時の総件数減算と従来一覧での `hostFilters` 絞り込み判定もあわせて対応し、キャッシュ混在防止のため `meeting-minutes-page.js?capability=total-count-v1` で読み込みます。新規ファイルの追加はなく、既存の公開 export は維持しています。

## 0.52.64 candidate — npm公開前

4 件の変更が公開に含まれます（#1677・#1678・#1680・#1682）。後方互換で、利用者操作は通常は不要です。ただし、`ui/` のファイルを 1 つずつ列挙して自前で配信しているホストは、下記の `judgment-history/labels.js` を配信対象へ足す必要があります。

- #1682: 議事録画面の共通 UI `createMeetingMinutesUI`（`ui/meeting-minutes.js`・`ui/meeting-minutes-page.js`・`ui/meeting-minutes-page.css`・`ui/meeting-minutes/detail-view.js`）に、確認の状態を出さない表示を選べる任意引数 `hideConfirmationState`（既定 `false`）を追加しました。`true` のときだけ確認済み／確認待ちの印・操作・タブ・絞り込み・確認待ち優先の並びを非表示にし、旧 `waiting` 指定は「すべて」かつ新しい順へ戻します。省略時と `false` は従来どおりです。
- #1678: 判断履歴画面の文言・日付・ラベル変換ヘルパーを `ui/judgment-history/labels.js` へ分離する内部整理です。`ui/judgment-history.js` の公開 export と動作は維持しています。同梱のローカル Web ホスト（`src/local-web-host.ts`・`src/value-proof-review-http.ts`）の配信列挙へ追加済みです。

  - `judgment-history/labels.js`

- #1677: Antigravity 判断フック（`src/antigravity-judgment-hook.ts`・`src/antigravity-transcript-roots.ts`）で、Orca のセッション別 `agy-sessions/<32-hex>/brain/<conversationId>/.system_generated/{logs,steps}` ルートおよび `ANTIGRAVITY_APP_DATA_DIR` による最小スコープ固定に対応しました。従来の `.gemini/antigravity-cli/brain`・`.gemini/antigravity/brain` と `BRAINBASE_ANTIGRAVITY_TRANSCRIPT_ROOTS`、およびシンボリックリンク・親ディレクトリ逸脱の拒否条件は維持しています。
- #1680: 公開リポジトリの CI テストワークフロー（`.github/workflows/test.yml`）の実行ランナーを `ubuntu-latest` へ移行し、運用ガイドとランナー方針テストを更新しました。公開 API や実行時の動作には影響しません。

## 0.52.63 candidate — npm公開前

1 件の変更が公開に含まれます（#1675）。後方互換で、利用者操作は不要です。

- #1675: 公開共通 UI（受信箱キュー・議事録・世界画面）の表示と文言を改善しました。既存の export 名や API 契約は維持しています。

  - 受信箱キュー（`ui/inbox-queue.js`・`ui/inbox.css`）: 任意フィールド `priority`（`urgent` / `high` / `medium` / `low`）による優先度表示とグループ内ソートに対応し、「急がない」を「期限なし」、「保留」を「あとで」へ統一しました。未収集種別の注記もタブ帯横の「一部だけ」＋「?」ボタンへ整理しています。
  - 議事録画面（`ui/meeting-minutes-page.js`・`ui/meeting-minutes-page.css`）: 初回一覧の読み込み完了前にタブ件数へ `0` を仮表示しないようにしました。
  - 世界画面（`ui/world/`）: 案内文言を「AI の動き」「プロジェクト」表記へ整理し、停止状態の AI の `blocker_code` を日本語へ変換して表示する `WORLD_AGENT_BLOCKER_LABELS`・`worldAgentBlockerText` を追加しました。

## 0.52.62 candidate — npm公開前

1 件の変更が公開に含まれます（#1670）。後方互換で、利用者操作は不要です。

- #1670: 受信箱キューの共通 UI `createInboxQueueUI`（`ui/inbox-queue.js`・`ui/inbox.css`）で、未収集の種別があるときの注意書きを「ここに出ない種類があります」の 1 行と「?」ボタンに折りたたみました。種別の一覧と「件数には入っていません。」の説明は「?」を開いた詳細パネルに表示し、開閉状態は再描画しても保持されます。ボタンは 24px 以上でキーボード操作に対応し、API 契約は変わりません。

## 0.52.61 candidate — npm公開前

1 件の変更が公開に含まれます（#1666）。後方互換で、利用者操作は不要です。

- #1666: 判断 DAG の再生と版の比較に、省略可能な 3 つの機能を追加しました。使わない場合の artifact ID・outcome の ID・event set の ID・比較結果は変わりません。

  - ノードの `params`: 各ノードに JSON の設定値を持てます。runner には凍結した値を渡し、値は artifact ID に含めます。`params` を使った記録は 0.52.60 以前では読めません。
  - 割合の採点: `scoring.aggregator: 'ratio'` と `denominator_metric_id` で、合計どうしの割合を比べます。分母の合計が 0 のときは既定で失敗し、`zero_denominator_policy: 'zero'` を指定したときだけ 0 点にします。
  - 段ごとの悪化の禁止: `evaluateJudgmentDAGVersions` に `node_contracts` を渡すと、ノードごとに `pass` / `fail` / `skip` を返します。許容幅の既定は 0、観測の欠落と対象ノードなしの既定は `fail` です。判定は event set 全体の集計値で行うため、1 件ずつ確かめるときは event ごとに event set を作って評価してください。

## 0.52.60 candidate — npm公開前

7 件の変更が公開に含まれます（#1655・#1657〜#1659・#1662〜#1664）。後方互換で、利用者操作は通常は不要です。ただし、`ui/` のファイルを 1 つずつ列挙して自前で配信しているホストは、下記の 4 ファイルを配信対象へ足す必要があります。

- #1664: Canonical Task に実行モード契約 `execution_mode`（`agent_executable` / `record_only`、既定値 `agent_executable`）を追加しました。契約型・正規化関数・PostgreSQL スキーマ（`contracts/canonical-task/store-schema.sql`）・サービス・MCP タスクツール（`create_task` / `update_task`）で受け付け・検証・保存・更新に対応します。省略時は従来どおり `agent_executable` を維持します。
- #1655・#1658・#1659・#1662: 議事録・人と会社・判断履歴・世界の画面コードを別モジュールへ分ける内部整理です。従来の公開名と動作は維持しています。この整理で `ui/` に次の 4 ファイルが増え、うち `meeting-minutes/`・`people-and-companies/`・`judgment-history/` の 3 ファイルは同梱のローカル Web ホスト（`src/local-web-host.ts`、判断履歴は `src/value-proof-review-http.ts` も含む）の配信列挙へ追加し、`world/world-scene.js` は `src/world-extension.ts` の配信対象へ追加しました。

  - `meeting-minutes/detail-view.js`
  - `people-and-companies/directory-workspace.js`
  - `judgment-history/references.js`
  - `world/world-scene.js`

- #1657・#1663: 本番ソースファイルの行数上限を検証するラチェット検査（`npm run check:file-line-ratchet`）と高変更頻度ファイルの参考レポートを追加し、PR の CI テストワークフローへ組み込みました。公開 API や実行時の動作には影響しません。

## 0.52.59 candidate — npm公開前

12 件の変更が公開に含まれます（#1642〜#1650・#1652・#1653・#1656）。利用者操作は通常は不要です。ただし、`ui/` のファイルを 1 つずつ列挙して自前で配信しているホストは、下記の 7 ファイルを配信対象へ足す必要があります。また #1646 により、`list_extension_entities` は登録されていない型を渡すと `unsupported_extension_type` を返します。

- #1646: `objective`・`variable`・`model`・`constraint` の 4 つを拡張型として登録しました。`list_extension_types`・`list_extension_entities`・`resolve_entity`（`types` 指定時）から読めます。`list_extension_entities` に登録されていない型を渡すと、`isError: true` と登録済みの型の一覧を伴う `unsupported_extension_type` を返し、登録済みで 0 件の型は従来どおり空の配列を返します。コア型の一覧と既定の検索対象は変わらず、新しい MCP ツールはありません。
- #1652: 受信箱キューの共通 UI `createInboxQueueUI` に、任意オプション `waitingLabel` を追加しました。非空文字列のときだけ、タブ見出し・件数の読み上げ・「〜から外れています」「まだ〜にあります」・空のときの文言を差し替えます。省略時の表示は従来どおり `対応待ち` です。
- #1650: 世界の画面を幅 900px 以下で開くと、確認の帯が「現在、選べる事業を確認できません」の案内に重なって読めない不具合を直しました。CSS のみの修正です。
- #1653・#1656: 世界の画面で、狭い幅の「いまの動き」枠を既定で畳み、固定メニューと重ならない位置に上げました。保存した枠の開閉は優先され、日本語名が未登録の種別の札は表示しません。760px 以下に限るのは枠の折りたたみと位置で、未登録種別の札を隠す変更は画面幅によらず効きます。
- #1642・#1643・#1644・#1645・#1647・#1648・#1649: 議事録・世界・人と会社・判断履歴の画面コードを別モジュールへ分ける内部整理です。従来の公開名と動作は維持しています。この整理で `ui/` に次の 7 ファイルが増え、うち `meeting-minutes/`・`people-and-companies/`・`judgment-history/` の 5 ファイルは、同梱のローカル Web ホスト（`src/local-web-host.ts`・`src/value-proof-review-http.ts`）の配信列挙へ追加しました。`world/` の 2 ファイルはこの列挙の対象外です。拡張機能のパス制限は変更していません。

  - `meeting-minutes/normalize.js`・`meeting-minutes/create-form.js`
  - `people-and-companies/model.js`・`people-and-companies/detail-page.js`
  - `judgment-history/normalize.js`
  - `world/world-model.js`・`world/world-sources.js`

## 0.52.58 candidate — npm公開前

1 件の修正が公開に含まれます（#1640）。後方互換で、利用者操作は不要です。

- #1640: 0.52.56 以前の画面部品を読み込んだままのタブで、議事録の画面が開かない不具合を直しました。議事録の画面は `meeting-minutes-page.js` を別名（`meeting-minutes-page.js?capability=list-count-note-v1`）で読み込み、古いタブに残った部品とは別の部品として扱います。

## 0.52.57 candidate — npm公開前

3 件の変更が公開に含まれます（#1629・#1637・#1638）。後方互換で、利用者操作は不要です。

- #1629: 議事録一覧の共通 UI に、オプトインのサーバー検索 `serverSearch: true` を追加しました。キーワードを `query` として一覧 API へ送り、読み込み済みの 50 件より古い会議も探せます。検索の応答は `absence_confirmed` が `false` でも受け付け、タブ・期間・参加者などの絞り込みは読み込んだ検索結果に対して画面側で適用します。指定しない、または `false` のときの動作は従来どおりです。
- #1637: `brainbase_knowledge_lookup` が、人物の案件所属（`project_memberships`）と RACI（`raci_roles`）、組織の関連組織（`related_orgs`、両方向）を返すようにしました。記録に別名がない場合の `aliases` と、別の項目名で登録された組織の本文は、不足と数えません。権限拒否やページ上限に達した読み取りは、引き続き不足として返します。人物と組織の read では、Graph API の読み取り回数が増えます。
- #1638: 受信箱の共通 UI `createInboxUI` に、最初のタブの表示名を差し替えるオプション `waitingLabel` を追加しました。省略時の表示は従来どおり `対応待ち` です。

## 0.52.56 candidate — npm公開前

同一 PR で 3 件の修正が公開に含まれます（#1367・#1632・#1633）。後方互換で、利用者操作は不要です。ただし #1633 により Plaud 会議ソースは、時差印のない `start_at` を UTC として扱います。

- #1367: タスクコメントの追記失敗時のフォールバック（`task_comment_unavailable`）を、読み取り時のフォールバック（`task_comments_unavailable`）から分離しました。入力検証で拒否された項目名を `TaskCommentArgumentError` の `field` として返します（未対応の入力キーやサーバー詳細は返しません）。
- #1632: `person` エンティティの `bio` と構造化プロファイル（`org`・`role`・`department`・`project_memberships` など）を `retrieval_evidence` と `brainbase_knowledge_lookup` で扱えるようにしました。`person` 以外の本文証拠判定は従来どおり厳格で、名前だけ・空の `person` は引き続き不足扱いです。`email`・`payload`・`filePath` などは公開しません。
- #1633: Plaud 会議の `startedAt` が 9 時間早く保存される不具合を修正しました。時差印なしの `start_at` を UTC として扱い（`plaudUtcOffsetMinutes` 既定 540 → 0）、`MEETING_SOURCE_LIST_REVISION` を 3 へ上げて、既存の接続は次回同期で一度だけ過去 30 日を再一覧します（取り込み済みは重複しません）。

## 0.52.55 candidate — npm公開前

同一 `org_id` 配下に複数の有効な RACI エンティティ（`raci_assignment`）が存在するとき、インデックス構築で重複 ID エラーとなり `list_entities` / `resolve_entity` が失敗する不具合を修正しました（#1627）。後方互換で、利用者操作は不要です。

- `GraphAPISource.convertToRACI` で、RACI の `id` に固有レコード ID（`entity.entity_id`）を優先し、空または空白のみのときだけ `payload.org_id` へフォールバックするようにしました。`org_id` は引き続き `payload.org_id`（未設定時は `entity.entity_id`）を保持します。
- `getEntity('raci', id)` は直接 ID 一致を優先しつつ、未一致時は有効な RACI のうち `org_id` が一意に一致する 1 件へフォールバックし、既存の単一 RACI 参照の互換性を維持します。
- `resolve_entity` の検索対象に `org_id` を加え、`get_context` でも `org_id` / `project_id` に紐づく RACI を全件収集するようにしました。

## 0.52.54 candidate — npm公開前

組織版ホストが、タスクの親子・依存を付け外しする MCP ツール `link_tasks` を公開するための契約を足しました。公開 API の削除・変更はなく、追加だけです。

- `@unson/brainbase-mcp/canonical-task-relation-tools` で、`link_tasks` のツール定義、リクエスト変換、レスポンス検証を公開します。種類は `parent`（親）と `blocks`（先に終わらせるタスク）、操作は `add` と `remove` です。
- OSS のローカル MCP サーバーのツール一覧は変わりません。Bot 用のツール許可リストにも入れていません。

## 0.52.53 candidate — npm公開前

非 git フォルダーで起動した Claude Code でも、判断フックを使えるようにする設定を足しました。既定の動きは変わりません。公開 API の削除・変更はなく、追加だけです。

- Claude Code 判断フック（`claude-code-judgment-hook`）の設定ファイルに、省略できる `allow_non_git` を足しました。`true` のときだけ、git の外（zip の展開先など）で始めたターンも Host へ送ります。省略時はこれまでどおり送りません。
- git の外のターンはリポジトリ名を送りません。送り先のプロジェクトは `project_code`、無ければ本人の唯一のプロジェクトになり、どちらでも決まらなければ Host の理由（`judgment_project_unresolved`）を警告に出します。
- ターンの途中で別のフォルダーや git リポジトリへ移ったときは、続きを送りません。`repositories` で対象を絞っているときは、git の外を送りません。

## 0.52.52 candidate — npm公開前

人と会社の画面（`ui/people-and-companies-view.js`）の「所属（会社）」で、役割が未入力の行に「役割: 未登録」を出さないようにしました。公開 API の変更はありません。

- 会社所属の役割は、登録済みのときだけ「役割: CTO」のように出します。未入力なら、ホストが `roleCode` を返すかどうかにかかわらず役割の行を出しません。理由と出典の表示はこれまでどおりです。
- 「関わるプロジェクト・役割（RACI）」の表示は変わりません。RACI の行で役割や責任範囲が欠けているときは、これまでどおり「未登録」と出します。

## 0.52.51 candidate — npm公開前

画面の表示を2点直し、議事録一覧に省略できる設定を2つ足しました。実行コードの変更は `ui/` だけです。公開 API の削除・変更はなく、追加だけです。

- 議事録一覧で「おすすめ」に当たる会議が0件のとき、最初の表示を自動で「すべて」に切り替えます。会議そのものが0件のときと、利用者がタブを選んだ後は切り替えません（#1614）。
- `createMeetingMinutesUI` に `initialView`（最初に開くタブ）と `onViewChange`（タブが変わったときの通知）を足しました。ホストはこれで URL とタブを同期できます。`initialView` を渡すと、上の自動切り替えは働きません（#1614）。
- 知識一覧（Directory）の列見出しと各行のセルを、読み上げソフトに表として伝えます。行の選択はタイトルのボタン1つで行い、種類の別名は表示前にそろえます。共通フィルタの選択肢は、控えめなボタンの見た目になります（#1369）。

## 0.52.50 candidate — npm公開前

画面の表示を4点直しました。実行コードの変更は `ui/` の表示だけで、公開 API の変更はありません。

- 判断履歴の詳細で、回答だけで終わった記録の実行状態を「実行しました」ではなく「完了しました」と出します。外部の操作が走ったように読めていました（#1606・#1609）。
- 判断履歴で、判断要約が空の記録（参照だけのターン）を、主の一覧ではなく折りたたんだ「記録の診断（判断要約なし）」に移しました。記録そのものは変わらず、選ぶと同じ詳細を開けます。そうした記録しか一致しないときは、履歴が空とは言わずその旨を出します（#1607）。
- 夜の記憶整理が `not_applicable` のとき、World の記憶状態にふつうの案内として出します（#1613）。
- スマホ幅で、プロジェクトのタブ列が折り返したときに、タブ帯の高さが戻らない表示崩れを直しました（#1612）。

このほかは単体テストの追加です（#1536・#1436・#1445・#1443・#1604・#1549・#1548・#1616）。

## 0.52.49 candidate — npm公開前

受信箱の「待たせている順」の形（`ui/inbox-queue.js`）を2点直しました。使っていないホストへの影響はありません。

- 行に、無くなる時刻 `expiresAt` を渡せるようにしました（任意）。その時刻以後までは「あとで」に選べません。選べる時刻が1つも無ければ、保留にできないことを伝えます。省略した場合と、`dueAt` だけの行はこれまでどおりです（#1599）。
- 送っている途中に画面を離れ、その後に失敗が分かった場合、次に開いたときに分かった理由を出すようにしました。これまでは「送った結果を確かめられていません」と出ていました（#1595）。

画面の表示も2点直しました（#1597）。プロジェクトの出典が `[object Object]` と出ることがあったのを、読める名前で出します。判断履歴で、取得済みの履歴があるのに検索の一致が0件のとき、「取得できた履歴はありません」と出ないようにしました。

このほかは単体テストの追加です（#1571・#1466・#1532・#1550・#1589・#1551）。

## 0.52.48 candidate — npm公開前

Judgment Host に、呼び出し側が選ぶディレクトリへ判断ジャーナルの読み書きと端末内の判断履歴の読み取りを限定する `journalScope` を追加しました（`runJudgmentHost`・`processJudgmentHook`・`readJudgmentFinalArtifact`・`createLocalJudgmentHistorySource` の任意オプション、`resolveScopedJudgmentJournalRoot` と型 `JudgmentJournalScope` を `judgment-host` から公開）。`journalScope` を省略した場合は従来のジャーナルを使います。指定した値が不正、または対象が存在しない場合は処理を止めます。フックの入力から値を取り出すことはありません。`company-os-evaluation` に、評価の記録と検証を呼び出し側のトランザクションで永続化する `createTransactionalCompanyOsEvaluationStore` と、その port 型（`CompanyOsEvaluationPersistence`・`CompanyOsEvaluationTransaction`・`TransactionalEvaluationRequest`）を追加しました。既存の評価ストアの挙動は変えていません。依存の `hono` を 4.13.18 から 4.13.28 へ更新しました（GHSA-fchq-xxfc-3c5m の対応）。リリース検証（`npm run release:validate`）は、`npm audit` の取得に失敗したときだけ最大 3 回再試行します。指摘がある場合や取得失敗が続く場合は従来どおり止まります。そのほかの変更は、単体テストの追加とテスト用スクリプトの調整です。

受信箱の共通部品に、待たせている順に並べて、その場で決められる形（`ui/inbox-queue.js`、`@unson/brainbase-mcp/ui/inbox-queue`）を追加しました。ホストが選んだときだけ使い、既存の `createInboxUI` の見た目と動きは変わりません。使い方は `docs/specs/inbox-queue.md` にあります（#1593）。

## 0.52.47 candidate — npm公開前

ワークスペースの共通スタイル（`ui/workspace-kit.css`）に、2 段の同意画面で使う `.bb-ws-consent*` 系の CSS クラスを追加しました。必須・任意の区画とバッジ、チェック行、アクション行、狭い画面での表示に対応します。既存のクラスは変更していません。同意の保存や判定は含まず、利用側が実装します。

## 0.52.46 candidate — npm公開前

**破壊的変更**: 公開型 `PersonProjectMembership.role_code` と、MCP の人物応答 `project_memberships[].role_code` を削除しました。役割は `raci_assignment` から読んでください。詳細は `docs/releases/unreleased-person-project-membership-role-code.md` にあります。

人と会社の共通 UI（`ui/people-and-companies-view.js`）で、プロジェクト所属行（`kind === 'project_membership'`）に「役割: 未登録」「責任範囲: 未登録」を表示しないようにし、同じプロジェクトに有効な RACI 割当（`raci_assignment`）が 0 件のときだけ補助注記として「RACI役割: 未割当」を表示します（会社所属の「所属（会社）」ブロックは従来どおりです）。あわせて、Graph 取得（`src/sources/graph-project-roles.ts`）でプロジェクト所属の `project_memberships` から `member_of.payload.role_code` の読み取り・設定を除外し、役割・責任範囲の正本を `raci_assignment` にそろえました。

## 0.52.45 candidate — npm公開前

議事録に文字起こしがある場合、詳細で「文字起こし」を開くと全文を読めます。最初は閉じており、要約本文を編集しても文字起こしは本文に入りません。

## 0.52.44 candidate — npm公開前

画面幅が760px以下のとき、共通台帳を初めて横にスクロールすると列幅が縮み、続けて横に動かせなくなる不具合を修正しました（#1569）。画面独自のレイアウトを使う台帳の表示は変わりません。

## 0.52.43 candidate — npm公開前

0.52.42 の上に積む版です。

議事録の共通 UI（`ui/meeting-minutes.js`・`ui/meeting-minutes-page.js`）で、確認・取り下げ・編集・作成・一覧/詳細取得のエラー表示を生の `HTTP 409` や英語ドメイン文・エラーコードのまま出さず、何が起きて次に何ができるかを日本語で案内します。確認・取り下げ・保存の実行中は同一文書の他操作を排他的に無効化し、確認ボタンは「確認しています…」、取り下げボタンは「取り下げています…」の進行表示（`aria-busy="true"`）と二重押し防止を行います。

また、版の行の作成者・確認の段・取り下げ行の人物 ID を明示表示名・詳細応答の `actor_names`・`loadParticipantNames` から表示名へ解決し、解決できない人物 ID は「不明な人」とします。取り下げ済みの会議は一覧・件数から防御的に除外し、横一覧（`pagePresentation: 'table'`）の引き出しで唯一の議事録を取り下げた後は「会議詳細を読み込んでいます。」で止めずに引き出しを閉じて一覧へ戻します（複数議事録会議や 2 列表示では取り下げ readback を直接描画します）。既存の export・DB・認証・権限ポリシーの変更はありません。

## 0.52.42 candidate — npm公開前

0.52.41 の上に積む版です。

判断の分類で、モデルの解釈に read domain（`judgment_history` または `personal_knowledge`）を1つでも含むクライアントには、もう一方の read domain も Host の語句で足せるようにしました（BB-130）。read domain を含まない旧クライアントの分類は変わりません。あわせて、ターンの状態をファイルまたは HTTP で共有する非同期ポートを main へ移植しています（#1384 の main 移植、#1530）。また、Slack の文字起こしファイルを処理する公開モジュール `@unson/brainbase-mcp/slack-channel-transcript-intake` を撤去しました（#1528。上の「次期版（未公開）の破壊的変更」を参照）。DB・認証・権限ポリシーの変更はありません。

## 0.52.41 candidate — npm公開前

0.52.40 の上に積む版です。

人と会社の共通 UI（`ui/people-and-companies-view.js`・`ui/people-and-companies-view.css`）で、人物の省略可 `title`（肩書）をディレクトリ行・ディレクトリ検索・台帳行・詳細ヘッダー・詳細項目に表示し、人物本体の省略可 `reason`（理由）と `provenance`（出典）を詳細項目に表示します（#1495 の main 移植）。`normalizePeopleAndCompanies` と `normalizeEntityDetail` で省略可フィールドの型を検証し、空・未設定・`sourceStatus: 'missing'` は `未登録` として扱い、旧ホストの未返却時は従来表示を保ちます。既存の export・DB・認証・権限ポリシーの変更はありません。

## 0.52.40 candidate — npm公開前

0.52.39 の上に積む版です。

Claude Code 判断フック（`src/claude-code-judgment-hook.ts`）の `forwardedToolPayload` で、組織 MCP（`brainbase_organization`）の判断履歴参照ツール（`mcp__brainbase_organization__brainbase_get_judgment_history_record`・`mcp__brainbase_organization__brainbase_list_judgment_history`）を明示ホワイトリスト（`BRAINBASE_ORGANIZATION_FORWARDED_TOOLS`）で `mcp__brainbase__*` と同様にダイジェスト要約せず Host へ転送します。これにより、Claude Code が組織 MCP 経由で過去判断を読み出した際にも Host が `record_id` と応答メタデータを認識して `judgment_history_read` 事象を記録できます。未許可の `mcp__brainbase_organization__*` や外部 MCP ツール、一般ツールは従来どおり `{digest, bytes}` に要約します。既存の `mcp__brainbase__*` ツール動作・`PERSONAL_KG_ANSWER_RECORD_BLOCK`・DB・認証・権限ポリシーの変更はありません。

## 0.52.39 candidate — npm公開前

0.52.38 の上に積む版です。

議事録の横一覧（`pagePresentation: 'table'`）の引き出し（詳細・作成・編集）を「1枚の紙」にそろえます。題名・状態・日時と参加した人・版の行・本文・決定と未決の順に読め、右上は鉛筆・⋯・×が同じ大きさで並びます。⋯から管理番号（会議・議事録・版のID）をまとめてコピーできます。古い版を見ているときは本文の上の版の行が知らせになります。作成が終わると、作った会議の詳細をそのまま開きます。引き出しでない2列表示は変わりません。

共通部品に `workspaceInputMode(document)`（マウスやタッチで押したボタンに枠線を出さず、キー操作のときだけ出す）、`workspaceFormRow({ appearance: 'boxed' })`（入力欄とプルダウンを同じ枠にそろえる）、`workspaceInputFrame` の `setTools()` と `closeButton`、`workspaceActionIcon(doc, 'more')` を足します。既存のexportは変わりません。DB・認証・権限ポリシーの変更はありません。

## 0.52.38 candidate — npm公開前

0.52.37 の上に積む版です。

共通 UI の `workspaceLedger` で、列が2〜6の台帳に `data-cols` を付け、`:where()` で行と同じ詳細度の等幅の列幅を当てます（#1225 の main 移植）。画面ごとの列幅の指定はこれまでどおり優先されます。画面のクラスを渡さない台帳だけ、760px 以下で列を縮めずに横スクロールにします。台帳・行・右レールの区画・通知カードの `className` は前後の空白を除いて付けます。既存のexport・エラーコードは変わりません。DB・認証・権限ポリシーの変更はありません。

## 0.52.37 candidate — npm公開前

0.52.36 の上に積む版です。

判断履歴で、判断契約が確定しなかった通常の記録（`missing_fields` に `judgment.contract_unresolved` を含む記録）は、「判断の内容は記録されていません」ではなく「判断契約が確定しなかったため内容を表示できません」と表示します。詳細の判断の理由は「判断契約が確定しなかったため理由を表示できません。」とし、足りない項目には「判断契約の確定」を示します。要約や理由がある記録の表示は従来どおりです。

## 0.52.36 candidate — npm公開前

人と会社の共通 UI で、会社作成時に利用側が省略可の `companyHomeOptions` を渡したときだけ、初期値未選択の必須セレクト（`homeCompanyId`）を表示して保存先の基準組織を明示選択できるようにします（#1348）。未指定時は従来どおり表示せず、自動選択も行いません。

議事録の共通 UI で、表形式の会議作成フォームにも `createBodyLabel` を反映します（#1356）。また、`summarizeTranscript` を渡したときだけ文字起こし欄と要約生成ボタンを表示し、明示操作で要約を生成・確認後に本文へ反映し、保存時は本文（`initial_body`）と原文（`transcript`）を分けて渡せるようにします（#1357）。

世界ビューの共通 UI で、AI エージェントを丸型アバターピンとして表示し、鮮度（TTL）付きの右レール詳細と下部の集約ボタンによる一覧・要対応導線を追加します（#1364）。`WorldAgent` に省略可の `avatar_url` を追加して許可 URL の画像表示と役割色イニシャルへのフォールバックに対応し、通常ピンの名称はズーム 1.35 以上、選択中・要対応ピンは常時表示します。稼働中ピンの鮮度期限超過時は再読込なしで期限切れ表示へ遷移し、集約ボタン位置は `--bb-world-agent-cluster-bottom` で操作パネルと重ならないよう調整します。既存の export・エラーコード・DB・認証・権限ポリシーの変更はありません。


## 0.52.35 — npm公開済み

判断ルール（`constraint`）は、下書き除外設定にかかわらず、採用状態（`adoptionState`）が `approved` または `active` のものだけを一覧と本文読取の対象にします。`foundation` 形式と直下の形式のどちらでも、未採用のルールは件数やカタログのダイジェストに影響しません。哲学・目的・世界モデルの扱いは従来どおりです。

## 0.52.34 — npm公開済み

Slack に投稿された文字起こしファイルを処理する公開モジュール `@unson/brainbase-mcp/slack-channel-transcript-intake` を追加します。`.txt`、`.vtt`、`.srt`、`.docx` に対応し、入力と DOCX の本文 XML はそれぞれ 2,000,000 バイトまでです。

`prepareSlackChannelTranscript` にファイル名、データ、投稿日時、プロジェクトコードを渡すと、会議名、会議日（日本時間）、正規化した本文とその SHA-256 を取得できます。Slack からのダウンロード、会議の保存、返信の送信は呼び出し側で行います。

## 0.52.33 — npm公開済み

判断カタログと本文読取で、哲学・目的・世界モデルに加えて判断ルール（`constraint`）を扱います。Graph の `foundation.condition` と直下の `condition` の両方に対応します。下書きを除く設定では採用状態が `approved` または `active` のルールだけを対象とし、退役・置換済み・却下・無効のルールは除外します。

`judgment.frame` に加えて `judgment.frame.constraint` を宣言したクライアントには4種を通知します。従来のクライアントには引き続き3種を通知し、既存の受領記録も検証できます。独自ホストでは `loadRecords` で `constraint` を取得できるようにしてください。

## 0.52.32 — npm公開済み

0.52.31 の上に積む版です。0.52.23 で出す予定だった候補（#1324）を、main に先に入った 0.52.31 の次の番号で出し直します。

人と会社の人物詳細で、組織版ホストが閲覧者の権限で絞り込んで返す省略可の情報を描けるようになります。人物の `member_of` を相手の種類で分け、会社への所属だけを「所属（会社）」と「所属を終える」の対象にし、プロジェクト宛ては「関わるプロジェクト」に出します。省略可の `projectRoles` / `projectRolesStatus` で、閲覧できる案件の役割（RACI）・責任範囲・理由・出典を出し、記録の無い項目は「未登録」、一部を読み取れなかったときは 0 件に見せずにその旨を出します。省略可の `viewerRelation` で、閲覧者と対象の人が共有する閲覧可能な案件と両名の役割を 5 つの状態に分けて出し、人と人の直接の関係は出しません。辺の `reason` と出典の `sourceStatus` も出し、出典は許可したキーだけを文字として出します（URL は `http:` / `https:` のみで、リンクにはしません）。部品は認可を行わず、受け取った結果だけを描きます。これらの項目が無い旧応答では従来どおりに描きます。一覧の列、書き込みの操作、CSS は変わりません。既存のexport・エラーコードは変わりません。DB・認証・権限ポリシーの変更はありません。

## 0.52.31 candidate — npm公開前

0.52.29 の上に積む版です。0.52.30 は別の候補（#1344）に予約されています。

onboarding で承認して Graph に登録した事実は、本文を `fact` 欄に持ちます。これまで `get_entity` の監査・`search`・所属の根拠は `fact` を本文として読まず、空でない事実でも `evidence_status: missing` を返していました（BB-241、develop #1345 の main 移植）。本文として読む欄（`BODY_EVIDENCE_FIELDS`）の最後に `fact` を足し、空でない文字列の `fact` を本文と見なします。空欄・空白だけ・文字列以外の `fact` は従来どおり missing です。根拠の判定（`source_status`）は変えません。`fact` は根拠に数えず、onboarding の `evidence_ids`・`evidence_ref`・`source_event_ids` も根拠の欄ではないので、onboarding の事実の `source_status` は missing のままです（出典は UNS-17634 で別に扱います）。既存の `content`・`statement` などの読み方と、`onb_onb_cand_` で始まる ID は変わりません。DB・認証・権限ポリシーの変更はありません。

## 0.52.29 candidate — npm公開前

0.52.28 の上に積む版です。0.52.25 で出す予定だった候補（#1327）を、main に先に入った 0.52.28 の次の番号で出し直します。

ADR-003 D1 の旧 Host 撤去に向けて、MCP サーバーの組み立てと HTTP 起動に注入口を足します（develop #1301 の main 移植）。`createServer` は `auth`（認証済みの呼び出し元）、`organizationTools`（組織側のツールの一覧と呼び出し）、`graphScope`（Graph の読み取り範囲の解決）を受けます。`startMcpHttpServer` は、リクエストごとに `createServer` か `serverOptions` を受け、認証済みの呼び出し元を `auth.principal` として渡します。型と既定値は `@unson/brainbase-mcp/server` の `BrainbaseHostInjection`・`BrainbaseServerAuth`・`BrainbaseOrganizationTools`・`BrainbaseGraphScopeResolver`・`LOCAL_GRAPH_SCOPE` として使えます。ステートレスの `statelessSessionId` は、MCP の `initialize` リクエストのときだけ呼ばれ、返した ID を `Mcp-Session-Id` として発行します。後続の POST は、クライアントがその ID を送り返してもステートレスに処理し、400「Server not initialized」にはしません。注入しなければ、これまでと同じローカル単一所有者の動きのままです。既存の export・エラーコードは変わりません。DB・認証・権限ポリシーの変更はありません。

## 0.52.28 candidate — npm公開前

0.52.22 の上に積む版です。0.52.23〜0.52.27 は別の候補（#1324・#1325・#1327・#1331・#1337）に予約されています。

MCP の共通ローダー（`createLocalMcpServer`）に、任意の `toolIntent` を足します（#1341 の main 移植）。設定したホストだけ、`tools/list` の全道具に任意の引数 `intent`（道具を呼んだ目的を1文で）を足し、handler の前に外して、鍵・メール・電話番号・12桁以上の数字・URL の query を伏せた文を `record` へ渡します。記録は待たず、失敗しても呼び出しの結果は変わりません。設定しないホストの `tools/list` と呼び出しは従来と同じです。使いにくさを報告する `send_feedback` の共通部品（`createMcpSendFeedbackRuntimeTool`、`SEND_FEEDBACK_TOOL`、入力の検査と整形）も足します。保存はホストが行い、書き込みを許す面にだけ出す想定です。既存のexport・エラーコードは変わりません。DB・認証・権限ポリシーの変更はありません。

## 0.52.23 candidate — npm公開前

0.52.22（#1299）の公開後に出す版です。議事録の一覧・詳細・作成画面で、参加者の ID（`per_xxx`）を人物名で表示します。人物名を確認できないときは「名前未確認」と ID を補助として表示します。人物名は画面ごとに 1 回の Graph 読み取りで一括取得し、参加者ごとの問い合わせを行いません。共通 UI の `createMeetingMinutesUI` はホストから `loadParticipantNames` と `participantDisplay` を受け取れます。DB・認証・権限ポリシーの変更はありません。

## 0.52.21 candidate — npm公開前

#1274 の世界モデル標準資源契約 `brainbase.world-model-resources.v1` を `@unson/brainbase-mcp/world-model-resources` から利用できるようになります。標準の変数・モデル・制約の定義、認知負荷と AI 作業の無駄の割合を評価する関数、業務資源の観測値を正規化する関数を提供します。欠測や期限切れの観測値は評価不能として扱います。

## 0.52.22 candidate — npm公開前

0.52.21（#1322）の公開後に出す版です。#1322 が先に公開される前提です。

議事録の画面で、会議作成フォームの本文欄の見出しと入力案内を、利用側が `createBodyLabel` と `createBodyPlaceholder` で渡せるようにします。未指定または空白だけなら従来の「本文（任意）」「会議の本文を入力」のままで、送信する項目（`initial_body`）は変わりません。表形式の議事録画面（`pagePresentation: 'table'`）では、利用側が `recommendGrouping: 'project'` を渡したときだけ、おすすめタブの会議をプロジェクトごとの見出し（件数バッジつき）で括り、プロジェクトの無い会議は「未分類」として末尾にまとめます。他のタブと、指定しない利用側の表示は変わりません。共通部品 `workspaceSettingsSection` に、件数をバッジで出す `countAppearance: 'badge'` を足しました（未指定は従来の「n件」）。DB・認証・権限ポリシーの変更はありません。

## 0.52.20 candidate — npm公開前

0.52.19（#1318）の上に積む版です。#1318 が先に合流する前提です。

判断履歴のツール（組織版の一覧・詳細）が、組織 API の応答に入っている入口 `antigravity`（Antigravity の IDE / CLI）を受け付けるようになります。これまで `JUDGMENT_HISTORY_ENTRYPOINTS` に `antigravity` が無く、組織 API が `coverage.sources` に必ず含める `antigravity` のせいで、一覧も詳細もすべて `judgment_history_invalid_response` になっていました。契約に無いほかの入口は従来どおり `judgment_history_invalid_response` で拒否します。既存のexport・エラーコードは変わりません。DB・認証・権限ポリシーの変更はありません。

## 0.52.19 candidate — npm公開前

ADR-003 D1 の残り 2 本（組織版の MCP 起動部と判断 Host）を公開版へ寄せるための 4 点を足します。`startMcpHttpServer` / `runServer` の HTTP 起動で、`protectedResource`（`createMcpProtectedResourceConfig`、または `MCP_HTTP_OAUTH_RESOURCE`・`MCP_HTTP_OAUTH_ISSUER` などの環境変数）を渡すと、OAuth の保護リソース情報（RFC 9728、`/.well-known/oauth-protected-resource`）を認証前に 200 で返し、未認証の 401 に `resource_metadata` 付きの `WWW-Authenticate` を付けます。設定がなければ従来どおり何も返さず、既定の値は持ちません。`startLocalKnowledgeDeliveryRecovery` は、Host の送信器へ任せる入力（`host`・`port`・`authMode`・`loadHost`）も受け、本人用ブリッジの判定（ポートなどの値は利用側が `ownerBridge` で渡す）に合うときだけ送信器を起動します。キューを自分で配る入力では `paths` を省いて `outboxDir` / `varDir` から送信ロックを導き、初回の配送失敗では起動を止めません。同梱の stdio MCP が `brainbase_resolve_turn` を一覧に出し、Host の解決接続（`judgmentResolution`）がなければ `judgment_resolution_unavailable` を返します。判断 CLI（`brainbase judgment:hook`）は、採用したターン入力を journal に `<turnRef>.turn-input.json` として保存し、Stop で消えていれば戻します。読み書きは `@unson/brainbase-mcp/judgment-turn-input` から使えます。既存のexport・エラーコードは変わりません。DB・認証・権限ポリシーの変更はありません。

## 0.52.18 — npm公開済み

退役 API が、型ごとの項目をまだ埋めていない Foundation Draft（目的・世界モデルなど）も退役できるようになります。Graph の履歴トリガー（`contracts/foundation/graph-history.sql` の `foundation-graph-history.v1`）は、これまで型ごとの項目の省略を `adoptionState` が `draft` の行にしか許さず、退役の書き込み（保管先 `candidate`、`authorizedUses` を `["draft"]` に絞る）で共通項目だけの Draft を SQLSTATE 23514 で拒否していました（Host では 503）。退役した行も、保管先 `candidate` かつ `authorizedUses` が `["draft"]` のときに限り Draft と同じ扱いにします。提案中・承認済みの行、判断に使う許可を持つ行、オントロジー側に保管された退役行は従来どおり厳格で、書かれている項目の型検査も変わりません。既存のexport・エラーコードは変わりません。認証・権限ポリシーの変更はありません。

## 0.52.17 — npm公開済み

判断の古い送信キューを、新しい送信キューへ記録を消さずに引き継げるようになります。`@unson/brainbase-mcp/judgment-event-outbox-compat` は、版名（`schema_version`）のない旧形式のキューファイルを読み、配送状態が正しいものだけを正規形式へ書き換えて、既存の `judgment-event-outbox` の配送規則に渡します。送信済みかどうかを確かめられない旧記録は、ネットワークに送らずバイト単位でそのまま dead-letter へ移します。`@unson/brainbase-mcp/judgment-host-compat` は、Host の `--read-audit` / `--read-repair` / `--deliver-knowledge-events` の呼び出し形を保つ互換ポートです。あわせて、同梱の stdio CLI が `brainbase_knowledge_event_record`・`brainbase_knowledge_retrieve`・`list_my_tasks` を公開し、接続がないときは `unavailable` を返します。`@unson/brainbase-mcp/local-mcp-runtime` から `runServer`・`toolsForMcpHttpAuth`・`startLocalKnowledgeDeliveryRecovery` を使えます。既存のexport・既定の動作・エラーコードは変わりません。DB・認証・権限ポリシーの変更はありません。

## 0.52.16 — npm公開済み

判断フックで、Personal KG を `search_personal_kg` で読んだのに、読んだ記録が質問に答えているかの判定（`brainbase_personal_kg_answer_record`）を記録せずに終わるターンを、Stop で 1 回だけモデルへ差し戻して記録させます。Host は `block_kind: 'personal_kg_answer_record'` の block を返し、同じターンでは 2 回目を返しません。Claude Code のアダプターはこの block だけをモデルへの差し戻し（`decision: 'block'`）にし、ほかの block は従来どおり通知のままです。answer_record は知識イベントとは別に記録するので、監査行と `event_set_digest` は変わりません。Personal KG を読まないターンと、記録があるターンの Stop は変わりません。DB・認証・権限ポリシーの変更はありません。

## 0.52.15 — npm公開済み

議事録の画面で、利用側が書き込み関数（`runMinutesWrite`）を渡したときだけ、会議の作成と新しい版の保存の間に「保存しています。」の仮表示を出し、保存先で確定した結果を読み直してから詳細を表示します。結果を確かめられないときは「保存結果を確認できませんでした。」と出し、利用側が確認の手段を渡していれば「保存結果を確認」で読み直せます。会議の作成は、利用側の作成範囲（`createWriteScope`）で前の作成結果が確かめられるまで次の作成を受け付けません。渡さない利用側の動作は変わりません。判断の履歴では、管理ターンの中で読んだ過去判断（`judgment_history_read` の事象で `status=found` の記録）を、判断記録の参照に `kind=judgment_history`・`usage=consulted` として載せ、画面の「判断の根拠」に「読んだ過去判断」として件数だけを出します。読んだことを「活かした」とは扱いません。DB・認証・権限ポリシーの変更はありません。

## 0.52.13 — npm公開済み

組織版の人物・会社・案件を読むとき、組織版Webと同じ有効性にそろえます。開始前・終了済みの所属や、見えない会社は所属に含めず、会社一覧が上限の500件に達したときは所属を「確認できない」（`unavailable`）と返します。`search` は RACI の型を保存名（`raci_assignment`）で問い合わせ、依頼していない型が返ったときは `graph_retrieval_response_invalid` で止めます。`get_entity` と `resolve_entity` は、出典（`source_reference` / `source_status`）と所属の根拠（`member_of_evidence`）を返します。RACI割当は役割・担当者・権限範囲を、人物は現役で見える案件の役割（`project_memberships` / `raci_roles` / `project_membership_status`）を返します。案件一覧が上限に達したときや 403・404 のときは `unavailable` と空の根拠を返します。DB・認証・権限ポリシーの変更はありません。

## 0.52.12 — npm公開済み

議事録の表形式の一覧で、まだ読み込んでいない古い会議があるあいだは、タブの件数を「50+」のように表示し、読み上げでも「50件以上」と伝えます。最初のページに確認待ちの会議がなくても、続きがあれば「確認待ち 0+」を選んだまま続きを読み込めます。すべて読み込むと、正確な件数に切り替わります。DB・認証・権限の変更はありません。

## 0.52.11 — npm公開済み

目的と世界モデルを、記録を消さずに退役できるようになります。`@unson/brainbase-mcp/foundation-graph-write` の `validateFoundationGraphRetirement` は、版の食い違い・退役済み・別案件・権限根拠なしを止め、退役後の記録を下書き扱い（`authorizedUses: ['draft']`）に固定します。判断の目録は退役した記録を外し、`BRAINBASE_CATALOG_EXCLUDE_DRAFT=true` のときだけ下書きも外します（既定は外さない）。`createGraphFoundationReaders` には、認証済みの組織版読み取り専用の `trustedRlsVisibility`（既定 `false`）が加わります。共通の目的一覧・世界モデル画面は、利用側が退役の操作を渡したときだけ退役ボタンを表示します。DBの変更はありません。

## 0.52.10 — npm公開済み

判断ハーネスの利用側が、SHA-256 で固定した `npm pack` の成果物から必要なモジュールだけを確認して読み込めるようになります（`@unson/brainbase-mcp/judgment-verified-module-loader`）。判断イベントの受け取り側は、状態ディレクトリを渡すだけで作れるようになり、呼び出し側が明示した `varDir` / `root` が環境変数より優先されます。既存の公開関数と既定の保存先は変わりません。

## 0.52.9 — npm公開済み

テスト用の `@unson/brainbase-mcp/testing/digital-twin` が、WorkOS の認証（ログイン、トークン更新、Device Code）と、3つの組織×4つの役割の組み合わせを手元で再現できるようになります。本番の動作は変わりません。

## 0.52.8 — npm公開済み

CLIは、コマンドを選んだ後に、その処理に必要なモジュールを読み込むようになります。

## 0.52.7 — npm公開済み

MCP ホストが、認証済みの利用者に用途ごとのツール一覧を提示できる独立プロファイルを `@unson/brainbase-mcp/mcp-runtime` から登録できるようにします。

## 0.52.6 — npm公開済み

Graph MCP の ID 指定による人物取得で、会社一覧が上限に達した場合も、取得済みの人物と記録上の所属を返します。

## 0.52.5 — npm公開済み

Graph MCP のホスト向けに、ID 指定で取得した人物の会社所属を有効な `member_of` から解決し、肩書を明示する公開関数を追加します。

## 0.52.4 — npm公開済み

## 0.52.3 — npm公開済み

目的エディター、成果ナレッジ、プロジェクトワークスペースで共通の読み込み表示を取り込む URL に capability を付け、古いタブに残った互換性のないモジュールが再利用される問題を修正します。詳細は `docs/releases/0.52.3.md` を参照してください。

## 0.52.2 — npm公開済み

判断履歴・成果ナレッジ・プロジェクトワークスペース・目的エディターで、読み込み中に共通のスケルトンを表示します。詳細は `docs/releases/0.52.2.md` を参照してください。

## 0.52.1 — npm公開済み

Canonical Task をホストに組み込むための公開サブパスと SQL スキーマを追加します。詳細は `docs/releases/0.52.1.md` を参照してください。

## 0.52.0 — npm公開済み

判断フレームに公開用の要約と理由を必須とし、組織の判断履歴を読むホスト向け MCP ツールと、ターン解決の読み取りドメインを追加しました。詳細は `docs/releases/0.52.0.md` を参照してください。

## 0.51.16 — npm公開済み

- RFC-004 の #1138・#1139・#1159・#1160 を取り込みます。判断ゲート v3.2、判断ノードの根拠評価モード、リモート HTTP フックのテレメトリーを追加します。詳細は `docs/releases/0.51.16.md` を参照してください。

## 0.51.15 — npm公開済み

- `0.51.14`（`main` / `d545e9ce1`）に #1146（`c9f9d9b45`）・#1140（`76031e0ae`）・#1153（`f6af2dcf5`）と、`develop` `b57ef77eb` までの ADR-003 OSS 部品11件（#1147・#1152・#1142・#1143・#1144・#1151・#1141・#1148・#1149・#1157・#1145）を順に cherry-pick したパッチ候補。RFC-004 の #1138・#1139 は含みません。
- 議事録 context の受領・MCP 部品、Honcho client、Canonical Task、MCP ツール、判断 MCP 契約、会議自動化、Graph MCP、知識イベントと学習の追加 subpath を公開します。議事録の outbox は、中断した処理を再開でき、実行済みか分からない処理は二度実行しません。詳細は `docs/releases/0.51.15.md` を参照してください。

## 0.51.14 candidate — npm公開前

- `0.51.13` の `main`（`74ec96254`）に #1150（`5e3a4b652`）の実行レシート送達スケジューラを移植しました。
- 公開サブパス `run-receipt-scheduler` を追加します。送達する件数と時間の上限、再試行の待機を利用側から設定できます。詳しくは `docs/releases/0.51.14.md` を参照してください。

## 0.51.13 candidate — npm公開前

- `0.51.12`（`main` / `6e99b4eac`）に #1154（`cab43c808`）を取り込んだパッチ候補。
- 対応する manifest で、過去の判断と本人の知識を参照する分類を選べます。公開型 `JudgmentRuntimeDomain` は従来の6分類を保ちます。詳細は `docs/releases/0.51.13.md` を参照してください。

## 0.51.12 candidate — npm公開前

- `0.51.11`（`main` / `560d58fe2`）に #1133（`883312017`、Item #933）を単独で cherry-pick したパッチ候補。
- Slack、Google、Plaud、Tactiq の状態付き Digital Twin をテスト用に追加します。詳細は `docs/releases/0.51.12.md` を参照してください。

## 0.51.11 candidate — npm公開前

- `0.51.10`（`main` / `4f0cd113a`）に、`cross-spawn` のロック更新 #1129 と World View Step 1 #1128 を順に cherry-pick したパッチ候補。
- `world-agents.v1` の AI 投影、テスト用 PJ の表示フィルタ、計器の制約チップを追加します。詳細は `docs/releases/0.51.11.md` を参照してください。

## 0.51.10 candidate — npm公開前

- `0.51.9`（`main` / `d86936d50`）に、Canonical Task のコメント一覧 #1117、コメント追加 #1118、アーカイブ指定付きタスク一覧 #1120 を順に cherry-pick したパッチ候補。
- `canonical-task-comment-tools` と `canonical-task-list-tools` の JS・型定義を公開します。詳細は `docs/releases/0.51.10.md` を参照してください。

## 0.51.9 candidate — npm公開前

- `0.51.8`（`main` / `db93501fc`）に #1123（`821df897ced4`、Item #561 / #172）を単独で cherry-pick したパッチ候補。
- Antigravity CLI 判断フックが転送開始の失敗を分類し、`last_start_error` にコードを保存する。後続ターンの開始が成功するとコードを消去する。
- 詳細は `docs/releases/0.51.9.md` を参照。npm 公開と利用ホストへの配備は別途確認する。

## 0.51.8 candidate — npm公開前

- `0.51.7`（`main` / `e15a6fd96`）に #1111（`9ef785cec`、Item #305 PR-1A）を cherry-pick したパッチ候補。
- `run_receipt.v1` に `source.type: 'orca'` を追加。Orca の5分スナップショットを受理し、任意のコスト・鮮度閾値・観測日時・停滞理由を検証する。コストの `null` と `0` は区別して保持する。
- 詳細は `docs/releases/0.51.8.md` を参照。npm 公開と利用ホストへの配備は別途確認する。

## 0.51.7 candidate — npm公開前

- `0.51.6`（`e249e7f92`）に `#1068`（`29973bff0`、`UNS-4244`）が既収録の `main`（`29973bff0`）へ、`#1109`（`7d633cb45`、Item #172 / #330）のみを単独 cherry-pick したpatch更新候補（他の未リリース `develop` コミットは含まない）。
- Antigravity CLI 判断フックの `stripOrcaInjectedPreambles`（Fix 2 / `UNS-7129` 修正）で、線形時間の厳密な ISO-8601 暦・時刻・閏年・タイムゾーン検証と 0 件剥離 no-op 時の原文無改変保持を実装し、無効日時の誤剥離と意図しない空白トリミングを解消した。
- `splitConcatenatedJsonTextBlocks`（Bug B Trap 2）で、Antigravity CLI が `\n` 連結した Markdown 先頭ツール出力から末尾の既知 MCP トレーラー最大 2 行（`connection_scope`・`brainbase-knowledge-owner-audit`）を偽装拒否付きで決定的に分離・復元できるようにし、`tests/antigravity-judgment-hook.test.ts` に回帰テストを追加した。
- `0.51.6` 以降 `main` に既収録の `#1068`（`29973bff0`）により、端末ログイン時の応答途切れ再試行と Claude Code 判断フック再登録時の進行中ターン後続送信停止を含む。
- 破壊的変更はない（詳細は `docs/releases/0.51.7.md` を参照）。npm公開と利用ホストへの配備は別途確認する。

## 0.51.6 candidate — npm公開前

- 0.51.5（`main` / `efabe4cce`）に `#1107`（`e4fd852b0`、Item #266 / #267）のみを単独 cherry-pick したpatch更新候補（他の未リリース `develop` コミットは含まない）。
- `src/judgment-task-progress.ts` の `zod` ランタイム依存を除去し、トリミング・文字数境界・own / 継承列挙キー厳格拒否を備えたゼロ外部依存バリデータへ置き換えることで、`dist/judgment-host.js` の外部依存ゼロと `node_modules` 非存在の隔離 tarball ロード互換を回復した。
- `tests/judgment-task-progress.test.ts`（Zod 4 `strict()` 互換境界テスト）および `tests/judgment-host-zero-external-deps.test.ts`（モジュールグラフ検査・隔離環境 import 回帰テスト）を追加した。
- 破壊的変更はない（詳細は `docs/releases/0.51.6.md` を参照）。npm公開と利用ホストへの配備は別途確認する。

## 0.51.5 candidate — npm公開前

- 0.51.4（`main` / `e743dbcbc`）に `#1105`（`8a6ae6b38`、URS-048 v4 案 C＋A / Item #220 `e4388`・Item #221）のみを単独 cherry-pick したpatch更新候補（他の未リリース `develop` コミットは含まない）。
- `@unson/brainbase-mcp/knowledge-promotion` の `buildOrganizationKnowledgeEvent` で `personal_share` + `decision` の `decision_authority.decider_id` を組織審査承認者 `approverPersonId` へ統一し、Graph mutation および `reconcileGraphProjection` の `decision_owner_person_id` も承認者へ整合させた。
- 申請者・所有者来歴（`owner_person_id`・`owner_consent_receipt_id`・`lineage`）および `withdrawPersonalShares` / `withdrawPromotedEntity` による本人撤回権限は引き続き `request.owner_person_id` に維持した。
- 破壊的変更はない（詳細は `docs/releases/0.51.5.md` を参照）。npm公開と利用ホストへの配備は別途確認する。

## 0.51.4 candidate — npm公開前

- 0.51.3（`main` / `862b25ea7`）に `#1094`（`5e902a369`、Item #184）・`#1095`（`ffa57f8c5`、Item #236）・`#1103`（`e67b2d2dc`、Item #172 / PR-A1）の 3 件のみを順番に cherry-pick したpatch更新候補（他の未リリース `develop` コミットは含まない）。
- Antigravity CLI判断フックで `mcp__brainbase__*` ツール入力から Antigravity 合成 UI キー `toolSummary` をストリップし、`mcp-tool-schema-portability` の Gemini プロファイルで `nullable: true` プロパティを `required` から除外して `Omit or pass null when unset.` 注記を付与した（`standard` プロファイルは無損失・無変更を維持）。
- `judgment-node-evidence` で `previous_result_tool_use_id` の空文字・省略・`undefined` を `null` へ正規化し、未知キー・不正型・シークレット混入文字列の fail-closed 拒否を維持した。
- 世界モデル再検証キューを公開 subpath `world-model-revalidation-queue` と読み取り専用 CLI `brainbase world-model:revalidation-queue` として追加し、公開契約 fixture へ登録した。
- 破壊的変更はない（詳細は `docs/releases/0.51.4.md` を参照）。npm公開と利用ホストへの配備は別途確認する。

## 0.51.3 candidate — npm公開前

- 0.51.2（`main` / `4a7abf68a`）に `#1092`（`c8374b248`、Item #165）のみを単独 cherry-pick したpatch更新候補（他の `develop` コミットは含まない）。
- Antigravity CLI判断フックで、`buildSystemMessageStep()` の `metadata.user_markdown` を削除して `hookcaller.go:56` の protojson panic を解消し、`systemMessage` と `additionalContext` をモデル文脈（`systemMessage.systemMessage`）へ統合した（従来のユーザー表示専用チャネルからモデル文脈統合への仕様変更を含む）。
- `PostToolUse` 発火時の `transcript.jsonl` 未 flush 時に `transcript_full.jsonl` および `steps/<stepIdx>/output.txt` から fail-closed でツール結果を回収できるようにし、候補の `[stepIdx]` 厳密限定・非 `ENOENT` 拒否時の即 `null`・`findToolEntryInTranscript()` の `toolUseId` 整合厳格化により並列ツール実行時の隣接ステップ誤回収を防止した。
- 破壊的変更はない（詳細は `docs/releases/0.51.3.md` を参照）。npm公開と利用ホストへの配備は別途確認する。

## 0.51.2 candidate — npm公開前

- 0.51.1（`main` / `1a653d52`）に `#1090`（`543991814`、Item #165）およびテスト専用の実行時間閾値安定化（`6580029ef`）のみを cherry-pick したpatch更新候補（他の `develop` コミットは含まない）。
- Antigravity CLI判断フックで、複数 JSON ブロックが連結された MCP ツール応答を O(n) で分割する `splitConcatenatedJsonTextBlocks` を追加し、`isTruncatedToolResult`・`extractToolResultTextBlocksFromTranscript`・`handlePostToolUse` で複数 text block として復元するよう更新した。あわせて 500k+ 文字線形時間回帰テストの経過時間上限を 5,000ms へ調整し共有ランナー負荷時の安定性を高めた。
- 破壊的変更はない（詳細は `docs/releases/0.51.2.md` を参照）。npm公開と利用ホストへの配備は別途確認する。

## 0.51.1 candidate — npm公開前

- 0.51.0（`main` / `8b9acad36`）に `#1088`（`8796d79e7`、Item #165）のみを cherry-pick したpatch更新候補（他の `develop` コミットは含まない）。
- Antigravity CLI判断フックで、`transcript_full.jsonl` および `.system_generated/steps/<n>/output.txt` から切り詰められたツール結果を復元する処理を追加し、`systemMessage` のみ返却時に `buildSystemMessageStep` が空文字列を返していた不具合を修正し、切り詰めマーカー・バナーURLパースの正規表現ReDoS要因を解消した。
- 破壊的変更はない（詳細は `docs/releases/0.51.1.md` を参照）。npm公開と利用ホストへの配備は別途確認する。

## 0.51.0 candidate — npm公開前

- 0.50.31に `develop`（`8271da54`）を統合するminor更新候補。0.50.25〜0.50.31で `main` に先行出荷した機能・セキュリティ修正はすべて保持する。
- **破壊的変更（組織機能のOSSからの削除）**: 予約（`./resource-reservations`・`./resource-reservation-http`、#1027）、メンバー招待（`./organization-member-invite`・`./organization-member-invite-http`、#1037、`develop` のみ存在）、実行の意図（`./execution-authority`・`./execution-authority-http`、#1040）をOSSから外した。前提となる組織版 `brainbase-organization` への移設PR（#1428・#1476・#1473）はいずれも `main` マージ済み。移行手順は `docs/releases/0.51.0.md` を参照。
- **破壊的変更（TypeScript公開型）**: `judgment-event-outbox`（#1084、RFC-002 PR-3b）で `JudgmentOutboxPostAck['candidate_id']` と `JudgmentOutboxReadback['candidate_id']` を `string | null` へ拡張し、`event.subject.type === 'episode'` かつ post/readback 双方が整合するときに限り `candidate_id: null` を受理する（非 `episode` は従来どおり非空文字列必須で fail-closed）。
- **新規追加・改善**: 世界モデルの逆引き影響インデックスと反証リンクを公開subpath `world-model-impact-index` として追加（#1044）。MCPツール定義へのポータビリティ適用（#1046・#1063）、Canonical Task の nullable `start_at` 追加（#1010）、`judgment-host` の有効Git作業ツリー探索とタスク準備再計画ゲート（#970・#973・#976）、`automation-run`・`knowledge-continuation`・`durable-waits` の状態遷移整合と再試行修正（#1015・#1034・#1035・#1036）、注意/エラー通知の区別と非キャンバス世界の凡例開閉・プロジェクト概要メトリクスの container query 化（#960・#961・#996）、運用runbook追記（#1057・#1079）を含む。npm公開と利用ホストへの配備は別途確認する。

## 0.50.31

- 0.50.30に、持込記録の一覧を重複させず、共有部品の右詳細・手順の帯・候補の選択で組み立てられる明示選択を追加したpatch更新（#1081、#1082）。個人版の既定の一覧と詳細は維持する。
- 詳細の取得先IDと取り込みの識別情報を照合し、古い応答や閲覧できなくなった記録を残さない。候補の操作欄は中間幅でも読める形へ切り替える。持込記録に関する表示語をそろえる。
- 今回の更新は取得・認可・保存の契約を変更しない。npmには2026-11-25 08:20:16 JSTに公開した。利用ホストへの配備は別途確認する。

## 0.50.30

- 0.50.29に、Antigravity CLI判断フック（公開subpath `antigravity-judgment-hook`・CLI `judgment:antigravity-hook` / `judgment:install --target antigravity`、#1077）と本人JWTのホスト側project解決（#1032）、RFC-002 PR-1の `judgment-event-adapter` `project_code` マルチプロジェクト伝播と outbox `projectCodes` スコーピング（#1070）、および RFC-001 v2.0（既定OFFのライブ推論ゲート v3.1・セッション内ミニ世界モデル v2 と非digestテレメトリ・公開subpath `judgment-reasoning-audit` とオフライン7項目二値監査 / PoLL 2-of-3 審査、#1045・#1047・#1061・#1062・#1069）を加えたpatch更新（#1083）。
- Antigravity CLI判断フックの `transcriptPath` 読み取り（`last_assistant_message` / 非システム `USER_INPUT` 補完）は、カーネル強制のルート境界・シンボリックリンク禁止保証のため Linux 5.6+（`openat2(RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS)`・対応アーキテクチャ `platform.machine()` 許可リスト: `x86_64` / `amd64` / `aarch64` / `arm64` / `i386` / `i686` / `armv7l` / `armv6l` / `riscv64` / `s390x` / `ppc64le` / `ppc64` / `loongarch64`・`/proc/self/fd`・固定パス `python3`）および OS `flock` 環境を対象とする。macOS / Windows や未対応アーキテクチャ等の非対応環境（または `openat2` が制限されたコンテナ環境）ではフォールバックせず安全側（fail-closed）で transcript 読み取りを拒否（空扱い）し、フック本体は fail-open 応答（`{}` / `{"decision":""}`）を維持する。
- TypeScriptの公開型破壊的変更を含む: `JudgmentKnowledgeEvent['applicability_scope']['project_code']` を `'brainbase'` リテラルから `string` へ拡張（#1070）し、`RemoteJudgmentHookHost`・`JudgmentExecutionHostType`・`JudgmentRuntimeRuntimeContext['host']`・`JudgmentRuntimeRuntimeContext['entrypoint']` に `'antigravity'` を追加（#1077）。移行手順は `docs/releases/0.50.30.md` に記録する。
- 本人JWT認証の `claude-code` 呼び出しで `project` を省略した場合の挙動は、従来の `invalid_project_code` からHost側での自動解決（`resolveProjectCode` または本人の単一project）または新規エラー（`judgment_project_unresolved` / `judgment_project_lookup_failed`）へ変わる（#1032）。それ以外の既存のランタイム既定動作と認証・権限の境界は維持する。npmには2026-11-25 07:25:23 JSTに公開した。利用ホストへの配備は別途確認する。

## 0.50.29

- 0.50.28に、Gemini / OpenAI / Claude / Codex 間でMCPツールの `inputSchema` を正規化・検証する公開subpath `mcp-tool-schema-portability`（#1046、#1063）を最小差分で加えたpatch更新（#1076）。
- 追加だけで、既存のsubpath、MCPツール、既定の振る舞いは変更しない。npmには2026-11-25 03:48:12 JSTに公開した。利用ホストへの配備は別途確認する。

## 0.50.28

- 議事録の共通UIの`canEditMinutes`へ対象の会議・文書を渡し、編集可否と不可理由を受け取れる後方互換の契約を加えたpatch更新（#1073）。プロジェクト選択の案内を権限不足と分ける。
- 従来のbooleanを返すホストも利用でき、認証・権限の判定は変更しない。npmには2026-11-24 23:45:53 JSTに公開した。利用ホストへの配備は別途確認する。

## 0.50.27

- 0.50.26に、プロジェクト詳細をホスト追加タブ・概要・記録探索・その場の設定編集で組み立てる共通UIを加えたpatch更新（#1071、#1072）。初期表示の記録集合と正規IDによる追加を保ち、明示的な詳細表示では配置・ラベル・拡大縮小をそろえ、ID未取得の資料、未確認・部分取得・失敗の区別、入力中のfocusと保存結果確認を保持する。
- 個人版の既定2タブと取得・認可経路は維持。編集操作の表示を「編集」「キャンセル」「変更履歴」にそろえ、判断そのものの訂正・取り消しは変えない。npmには2026-11-24 16:23:45 JSTに公開した。利用ホストへの配備は別途確認する。

## 0.50.26

- 0.50.25のClaude Codeの判断フックで、ターンの記録に最後に成功した`brainbase_resolve_turn`の契約を付けて送るpatch更新（#1065）。これまでは最初の受け取りを付けていたため、組織版の判断の履歴に出なかった。resolve_turnが無いターンは今までどおり最初の受け取りを付ける。別の人・別のテナント・別のproject・別のturnの契約は送らない。
- 公開APIと既定の振る舞いは変更しない。npmには2026-11-24 12:56:28 JSTに公開した。利用ホストへの配備は別途確認する。

## 0.50.25

- 0.50.24に、`brainbase login` で本人のtokenを手元に保存して自動で更新する公開subpath `brainbase-login`（#1041）と、Claude Codeの判断フックを `judgment:install --target claude-code` で登録する公開subpath `claude-code-judgment-hook`（#1042）を加えるpatch更新候補。
- 追加だけで、既存のsubpathと既定の振る舞いは変更しない。npmには2026-11-24 02:40:55 JSTに公開した。

## 0.50.24

- 0.50.23に、判断の依頼のプロジェクトを決める順序を公開subpath `judgment-project-binding`（`selectJudgmentProjectBinding`）として加えるpatch更新（#1048）。npmには2026-11-23 08:44:58 JSTに公開した。Claude Codeのターンで明示したプロジェクトを、公開relayのrepoの紐づけより優先する。候補が無ければ `null` を返す。
- 追加だけで、既存のsubpathと既定の振る舞いは変更しない。利用ホストへの配備は別途確認する。

## 0.50.23

- 一覧の割合の帯、空の一覧の案内、小さな状態の札と件数0のタブ、縦に並べる入力欄、コピーのアイコンを、明示して選ぶ共通部品として加える（#1029、#1030）。件数が分からないときは0と出さずに受け付けない。既存の既定の見た目は変更しない。

## 0.50.22

- 行の小さな操作、まとめた選択肢の一覧、選択の帯、チェックボックス、状態の札、お知らせ、読み込み中の行、確認と開閉の見た目を、明示して選ぶ共通部品として加える（#1028）。既存の既定の見た目と呼び出しの契約は変更しない。

## 0.50.21

- 共通ヘッダーにタブを渡したとき、ページ名が消えていた不具合を直す（#1026）。ページ名を1行目に残し、タブ・検索・操作をその下に並べる。狭い画面では操作をページ名の下に折り返す。

## 0.50.20 candidate — npm公開前

- 0.50.19に、判断の履歴の絞り込み（検索・期間・プロジェクト・判断したAI）を一覧の直上に常に並べる変更を加える（#963、UR-016）patch更新候補。件数行を「取得済み・条件一致・表示・総数」の形にそろえ、全件数が分からないときは総数を「未確認」と出す。
- `memory:list` が壊れた受付記録ファイルで失敗したとき、もう一方の読み込みが終わるまで待ってから失敗を返し、正本のロックを残さない（#1024）。
- 正本ロックを同じプロセス内では来た順に待ち、正本ファイルを同時に読む（#1023）。待ち時間の上限（既定5秒）は順番待ちとロックの取得を合わせた時間に掛かる。壊れたファイルが複数あるときは従来と同じ順で最初のファイルを名指しする。
- 公開API、MCPツールの動きは変更しない。npm公開と利用ホストへの配備は別途確認する。

## 0.50.19 candidate — npm公開前

- 0.50.18に、hosted MCP で Claude Code の判断hookを受け取るHTTPの受け口を公開subpath `remote-judgment-hook-http` として加える（#990）patch更新候補。認証はホストが先に確かめ、共有bearerや会社権限の認証では remote の Claude Code 宣言を受け付けない。
- 受け付けた Stop のあと判断のjournalを組織APIへ送る公開subpath `judgment-journal-turn-publisher` を加える。既存の公開API、MCPツールの動きは変更しない。npm公開と利用ホストへの配備は別途確認する。

## 0.50.16 candidate — npm公開前

- 議事録の横一覧・条件小窓・右詳細を共通部品で組み立てる明示選択を追加。現行版の最小確認状態を一覧summaryへ投影する。
- 本文の新版保存・旧版保持・未保存保護と、確認・取り下げ・外部参照・失敗と再試行を維持。取得・認可経路と配色の値は変更しない。npm公開と利用ホストへの配備は別途確認する。

## 0.50.15 candidate — npm公開前

- 0.50.14に、世界の配置moduleから外した `districtStreetLots`・`districtGroundPlan` を0.50.8と同じ中身で戻す（#1002）patch更新候補。配備前に開いたタブの読み込みを守るための互換で、世界タブの見た目と動きは変えない。
- 世界の配置以外の公開API、MCPツールの動きは変更しない。npm公開と利用ホストへの配備は別途確認する。

## 0.50.14 candidate — npm公開前

- 0.50.13に、世界タブを世界・事業・仕事の集まりの3つの縮尺で見せ、縮尺ごとに「いまの動き」を出す（#998）patch更新候補。
- 事業の区画は庁舎を中心に輪で外へ広がる。仕事が増えても一方向に長く伸びない。
- 世界タブ以外の公開APIとMCPツールの動きは変更しない。npm公開と利用ホストへの配備は別途確認する。

## 0.50.13 candidate — npm公開前

- 0.50.12に、判断の枠組みの証拠判定を公開subpath `judgment-frame-evidence` として加える（#995）patch更新候補。組織版のHostにあった判定を移したもの。
- `hasCompleteJudgmentFrame` は、同じ会話で読んだ一覧のdigestを受け取る。その依頼で一覧を読んでいなくても、本文の取得と記録が同じdigestで成功していれば完結と判定する。既存のHostとMCPツールの動きは変更しない。
- npm公開と利用ホストへの配備は別途確認する。

## 0.50.12 candidate — npm公開前

- 共通ヘッダーを52px・下線付きへそろえ、タブと右の道具を渡すslotを追加するpatch更新候補。
- 見方タブ、コンパクト検索・候補選択、条件チップ、丸い選択肢、2列の操作小窓、右から開く入力枠、色帯付きの札行と並び替えの動きを共通部品へ追加する。既存の公開APIと既定の見た目を保持し、新しい見た目は明示選択で使う。

## 0.50.11 candidate — npm公開前

- 0.50.10に、共通部品のdialogの背景クリックを`closedby="any"`でブラウザに任せる変更（#992）を加えるpatch更新候補。未対応のブラウザでは、これまでの判定を代替として残す。
- `ui/`に古い書き方が入ると落ちるテストと、対応ブラウザの基準を足す。認証・権限・保存後のreadbackの契約は変更しない。
- npm公開と利用ホストへの配備は別途確認する。

## 0.50.10 candidate — npm公開前

- 0.50.9にUNS-363 / #989のpersonal_knowledge_rejectを追加するpatch更新候補。ローカルモードでは「local retraction is not supported」エラーで失敗し、ネットワークI/Oやファイルへの書き込みは行わない。
- 0.50.9のUIの見出しと「？」ヘルプの動作を保持する。認証・権限・保存後のreadbackの契約は変更しない。
- npm公開と利用ホストへの配備は別途確認する。

## 0.50.2 candidate — npm公開前

- `develop` cba9d949 までをまとめて公開するpatch更新候補。
- UNS-333: 共通の議事録画面は最初に新しい順の50件（`limit=50`）だけを読んで表示し、続きは「もっと見る」で `next_cursor` から読む。core の一覧は会議日時の新しい順に並べ、続きは会議IDで再開する。続きの読込に失敗しても読込済みの行は残し、再試行と初回からの再読込ができる。不正なカーソル・不正なIDは拒否する（#946）。
- UNS-333: Node 20 の共有runnerで5秒を超えた stdio の接続オンボーディング契約テスト1件だけ、上限を15秒にする（#946）。
- UNS-231: task-save の基準比較表を作るツールと検証文書を追加する（#945、公開packageには含まれない）。
- これは公開候補の記録。npm公開と利用ホストの本番反映は、別の検証で確認する。

## 0.50.1 candidate — npm公開前

- `develop` bb2a2fa4 までをまとめて公開するpatch更新候補。
- UNS-264: 議事録一覧に `limit`（既定100、最大500）と `cursor` を足し、続きがあるときだけ `next_cursor` を返す。返す形 `{ state, meetings, absence_confirmed }` は維持し、一覧に版の本文は入れない。不正な `limit`・`cursor` は422。共通の議事録画面は `next_cursor` を辿って全件を表示する（#939）。
- UNS-264: 引数なしの `list_meetings(context)` は今までどおり全件の配列を返し、options を渡したときだけ `{ meetings, next_cursor }` を返す（#943）。
- UNS-291: judgment DAG を外部レビューagentに合わせ、契約ファイルのハッシュを更新する（#940, #944）。
- UNS-36: VibePro producer の公開契約4つをCIで実行する（#937）。
- これは公開候補の記録。npm公開と利用ホストの本番反映は、別の検証で確認する。

## 0.50.0 candidate — npm公開前

- `develop` 8d1449bc までをまとめて公開するminor更新候補。
- UNS-59: 所有権サーベイの検証を `src/ownership-survey.ts` としてOSSへ移す（#936）。
- 公開MCPにagent限定のTask queueの7つの道具と共通契約テストを追加する（#930）。ホストが `QueueTaskBackend` を注入したときだけ登録し、既存の道具は変えない。
- OSS公開契約のfixtureと照合テストを追加する（#931・#932・#933）。
- 議事録名が空のときは `minutes_title` を送らず既定名にする（#926）。stage3bのbundleでEXDEV時に同じディレクトリへのcopyとrenameへ戻す（#927）。
- Growin UIの要望 RQ-151・152・153（#897）、会議要約の取り込み（#906）、開発依存の更新（#928）、PR本文のBrainbase行のCI（#925）。
- これは公開候補の記録。npm公開と利用ホストの本番反映は、別の検証で確認する。

## 0.49.1 candidate — npm公開前

- 共通ナビゲーションに、ホストが見出しリンクのアイコン・クラスとグループの余白を指定できる後方互換の設定を追加する。未指定時の表示、行き先、選択状態、権限による非表示は維持する。
- これは公開候補の記録。npm公開と利用ホストへの反映は別に確認する。

## 0.49.0 candidate — npm公開前

- RQ-113: ソースに依存しないentity index builderを `@unson/brainbase-mcp/entity-indexer` として公開するminor更新候補（#920）。
- `buildIndex`・`createEmptyIndex`、lifecycle helpers、ontology registry、`EntitySource`・entity型、構造型の `RetrievalEvidence` を提供する。既存の `createEntityIndexCache` のbuildとして利用できる。
- 配列でないcollection、空id、activeな重複idはエラーにする。`GraphAPISource`・認証・evidence関数はホスト側に残す。
- これは公開候補の記録。npm公開と利用ホストの本番反映は、別の検証で確認する。

## 0.48.4

- ローカルshellのsidebarと世界canvasのdrawer・helpにfallback付きモーショントークンを適用し、durationとreduced motionの挙動を維持する（#909）。
- 共有モーショントークンを追加し、drawer退場を150ms、通知消去を200msへ短縮。入場・検索帯・モバイル・reduced motionの挙動を維持する（#909）。
- 受信箱・情報の「種類」・プロジェクトの記録のタブを矢印キーで切り替え、選択の下線をすべらせる（#903）。
- 共通の主ボタンを目立たせ、パンくずと受信箱の期限切れの文字を読みやすくし、受信箱の取得失敗の理由を開いて見せる（#904）。
- Workerの判断を共通の形式でローカルoutboxへ書く送り口の契約と骨格を追加する。既定では外部へ送信しない（#907）。
- 用途に合う既存UI部品の再利用を推奨しつつ、資料の取得・部品利用・登録・デザイン確定を機能開発の前提にしない方針を明記する（#908）。
- 正式リリース検証のVitest並列数を4から2へ下げる（#912）。
- 判断ライフサイクルのHost builderとの一致を確かめるテストを、実行環境に左右されないようにする（#914）。
- npm公開済み。`latest`は`0.48.4`を指し、`gitHead`は`28e45e4b`。利用ホストへの取り込みと本番反映は、別の検証で確認する。

## 0.48.3 candidate — npm公開前

- 共通UIのトークン（`ui/brainbase-tokens.css`）に `--bb-color-muted-on-surface` を追加する。色付きの背景では `--bb-color-muted` をこのトークンへ切り替え、小さな補助テキストを読みやすくする（#911）。
- これは公開候補の記録。npm公開と利用ホストの本番反映は、別の検証で確認する。

## 0.48.2 candidate — npm公開前

- 共通UIのトークン（`ui/brainbase-tokens.css`）を紺・ミントのテーマとNoto Sans JPへ切り替える。フォントは `--bb-font-sans`・`--bb-font-weight-medium`・`--bb-font-weight-body` で指定する。状態色の意味を保ち、ホストは引き続きトークンを上書きできる（#910）。
- これは公開候補の記録。npm公開と利用ホストの本番反映は、別の検証で確認する。

## 0.48.1 candidate — npm公開前

- 0.47.5以前の `workspace-kit.js` を読み込んだままの古いタブで、判断の履歴・目的と現状の画面が `workspaceLoadingStage` を取れず開かなかった。両画面は `workspace-kit.js?capability=loading-stage-v1` から読み込む。
- これは公開候補の記録。npm公開と利用ホストの本番反映は、別の検証で確認する。

## 0.48.0 candidate — npm公開前

- `develop` をまとめて公開する。0.47.3〜0.47.6 で `main` にだけ出した変更も含む。
- 受信箱に今日決めることの表示と元に戻すを追加し（#881）、取得元が使えないときの空表示を直す（#894）。行の操作で、送信中の停止・成功の表示・読み上げ・`facts`・行内の確認・期限の表示を扱う（#898）。
- 共通UIに待ち時間の表示（#866）、薄いヘッダーと右詳細パネル（#874）、タブの見た目（#883）、議事録の検索帯（#886・#888）を加える。
- Canonical Taskに `record_kind` と台帳列を加える（#870）。利用側は追加の列を先に適用してから取り込む。
- リリースノートの下書きの抽出（#896）、埋め込みの上流エラー本文の記録（#869）、zod 4（#868）、npm audit の修正（#867・#899）。
- これは公開候補の記録。npm公開と利用ホストの本番反映は、別の検証で確認する。

## 0.47.2 candidate — npm公開前

- 共通の1列操作帯 `workspaceCompactToolbar` を追加。議事録は `toolbarPresentation: 'compact'` の明示指定で、作成・文字検索・フィルター・並べ替えをまとめる。既存expanded/inlineの契約は維持する。
- フィルターのcaret/解除、適用中の識別、neutralなcontrol状態を共通化。空状態は一覧内、失敗/再試行は操作帯の下、詳細ロードはdrawer内に保持する。更新順でもカード形式と日時未登録の順序を保つ。
- これは公開候補の記録。npm公開と利用ホストの本番反映は、別の検証で確認する。

## 0.47.1 candidate — npm公開前

- 共通UIへタイトルだけの44px固定ヘッダーと継続更新できる右詳細drawerを追加する。世界などの没入型画面はヘッダーを出さない。
- 知識・議事録で `detailPresentation: 'drawer'` を指定できる。未指定時のinline表示、認証・権限・保存後readbackは維持する。閉じた後の非同期応答で再openせず、保存結果の再表示とfocus復帰を保持する。
- 共通UI Specへパーツ利用の規約をまとめ、AGENTS.md/CLAUDE.mdから参照する。
- 公開候補の記録であり、npm公開・registry readback・組織ホストへの取り込み・本番反映は別途確認する。

## 0.47.0 candidate — npm公開前

- `canonical_tasks` に bot task queue 用の nullable 列 `claimed_by`・`claimed_until`・`status_detail` を追加する（`ADD COLUMN IF NOT EXISTS`）。`status_detail` の CHECK（started / waiting_for_review / blocked / NULL）、claim の組の CHECK、部分索引 `canonical_tasks_claimed_by_until_idx` を含む。状態の5値 CHECK と GRANT は変えない（#861）。
- 公開CIの正式リリース検証ジョブ `formal-release-validate-linux` を self-hosted runner で実行する。npm publish ジョブは `ubuntu-latest` のまま（#860）。
- これらは公開候補の記録であり、consumer検証、npm公開、registry readback、本番反映は未確認である。

## 0.46.1 candidate — npm公開前

- Plaud MCP 0.3.12+ の `untrusted-user-data` ラッパーを `payloadOf` で展開する。list の未知形状は空同期にせず失敗し、`listRevision` が 2 未満のときは 30 日分の再一覧を一度だけ行う（#856）。
- `@modelcontextprotocol/sdk` と `hono` を npm audit 対応の版へ更新する（#857）。
- これらは公開候補の記録であり、consumer検証、npm公開、registry readback、本番反映は未確認である。

## 0.46.0 candidate — npm公開前

- Canonical Taskの作成と監査の原子性を追加interfaceで提供する。`CanonicalTaskRepository.createWithAudit`（任意）、`CanonicalTaskAuditRepository.supportsTransactionClient`、`upsertAuditLog(entry, { client })`。両能力が揃う場合だけ同一DBトランザクションを使い、監査失敗時はTask INSERTをrollbackして `task_audit_unavailable` を返す。既存構成の挙動は変えない。
- PostgreSQL storeに `createWithAudit` を追加し、BEGIN/INSERT/監査/COMMITと失敗時ROLLBACKを実装した。`CANONICAL_TASK_PG_TEST_URL` 指定時の統合テストでcommitとrollbackを検証する。
- これらは公開候補の記録であり、consumer検証、npm公開、registry readback、本番反映は未確認である。

## 0.45.0 candidate — npm公開前

- 今回追加する公開subpathは `./run-receipt-port`、`./meeting-source-mcp-adapters`、`./meeting-source-sync-common-adapter` の3つ。`./run-receipt-port` は実行記録の保存・照会をホストのportへ差し込む `RunReceiptPort` と `assertRunReceiptPort`、`./meeting-source-mcp-adapters` は Tactiq・Plaud のMCP応答を共通の会議ソースへ整形するadapter、`./meeting-source-sync-common-adapter` は会議ソース同期の共通adapter契約を提供する。接続、OAuth、資格情報、保存はホストの責務とする。
- 既存の公開subpath `./mesh` を拡張し、`parseMeshEnvelope` を追加する。既存の封筒・ノード・問い合わせの検査と整形、送信受付の `answer_status: "unknown"` の生成に加え、JSON文字列または値を同じ厳格な境界で検査できる。ネットワーク・認証・暗号・永続化は行わない。
- 既存の公開subpath `./routines` を拡張し、3つのAPI（`assertRoutineProductionPorts`、`createRoutineProductionPorts`、`extractRoutinePersonalKgCandidates`）と、`RoutineProductionPorts` の11個のホストport（`reconcile`、`compress`、`buildNightOutput`、`verify`、`recallGraph`、`recallPersonalKg`、`generate`、`recordUsage`、`evaluateMetrics`、`createImprovementCandidates`、`listKnowledgeReviews`）を提供する。前者2つはportの組み立て時検査、後者は会議ごとのPersonal KG候補を `adopted`・`rejected`・`needs_review` に集計する。認証、保存、Personal KGへの昇格、外部送信はホストに委譲する。
- これらは公開候補の記録であり、consumer検証、npm公開、registry readback、本番反映は未確認である。

## 0.44.2 candidate — npm公開前

- 世界の常設説明箱を除き、都市を選べない案内と見方・凡例は保持。
- 空を1ボタンの自動→昼→夕方→夜の巡回へ変更。現在と次の状態を読み上げ、Enter/Spaceの標準操作を維持。
- 共通通知surface `workspaceNotificationCard` を追加。世界の注意・重大なエラーを意味色で区別し、既存のエラー通知とロード表示も共通枠を利用。リンク・操作・理由・原文を保持。

## Unreleased — develop

- agent 限定の queue tools（`list_my_tasks` / `get_task` / `claim_task` / `claim_next` / `renew_claim` / `attach_evidence` / `update_status`）と、stdio / Streamable HTTP で共通の契約テストを `@unson/brainbase-mcp/queue-task-tools` と test 専用の `@unson/brainbase-mcp/testing/queue-task-tools-contract` で追加する。host が `QueueTaskBackend` を注入したときだけ登録し、既存の local-first の18 tools は変えない。検証はローカルの fixture backend で行った。実 API の応答 schema、durable replay、agent の principal binding は未確認（`story-mcp-queue-task-tools-v1`）。

- 0.10.0公開後の配布状態に合わせ、公開manualの状態表示を現行化
- 「人と会社」で人・会社を選ぶと、一覧が詳細のページに切り替わる。上に一覧へ戻る道と「何件中の何件目」・前後の移動、見出しの下にできる操作（所属を付ける・所属を終える・所属する人を加える）をまとめ、「消す操作は無く、終了日を入れて終える」ことを添える。書けない閲覧者には操作を押せない状態で出し、理由を出す（ホストの `readOnlyNote`）。名前の訂正の案内はホストの `recordFixNote` で差し替えられる。区分・種類・有効期間・IDはホストの右の欄（無ければページの中）に出す。一覧の上に「人を加える」「会社を加える」を並べる。書き込みの経路と規則、段の構成は変えない（`story-people-and-companies-detail-page-v1`）。

## 0.44.1 candidate — npm公開前

- 統合Canonical Taskの読み取り・保存処理と、段3の共通コアを追加する。共通コアは、ホストが渡す認証・テナント・保存portの境界を通して利用する。npm公開・本番配備・組織版ホストでの接続は未確認である。

## 0.44.0 candidate — npm公開前

- 議事録の画面（`createMeetingMinutesUI`）に任意の `meetingParticipants`（`read`・`candidates`・`link`・`unlink`）を足した。渡すと詳細の見出しの下に「参加者」の行を出す。結べた人は名前を `href` へのリンクにし、結べなかった人は「表示名（未確認）」の札、人ではない表示名は名前だけにする。札を押すとその場のパネルで候補（人物・名刺・会社）を根拠つきで出し、この人・名刺の名前で登録・新しい人として登録・会社に結ぶ・結ばない・あとで、を1件ずつ選ぶ。一括の操作は置かない。`status: 'none'` なら行を出さず、読めないときは「参加者を読み込めませんでした」と出す。渡さない呼び出しは今のまま（`story-meeting-participants-row-v1`、前提台帳 D17 段1、#832）。

## 0.43.0 candidate — npm公開前

- 新しい画面の部品「受信箱」（`ui/inbox.js`、`createInboxUI`）。タブは「対応待ち」と「お知らせ」。対応待ちは「答える・決める／承認する／振り分ける・取り込む／タスク」の区画に分け、止めているもの・期限の近いもの・新しいものの順に並べる。行に「あとで」（今日の夕方・明日の朝・来週の月曜の朝まで隠す）と「片付けた」を置き、ホストが付けた操作のボタンを出す。待っているものは種類ごとに読み、読めなかった種類は「読めませんでした」と出して0件に見せない。まだ集めていない種類は件数に数えずに1行で出す。待っているもの・片付けた・あとでの状態はホストの port が持ち、部品は書き込みの経路を持たない。左メニューの件数を同じ規則で数える `countInboxWaiting` も出す。段1の片付けた・あとでは閲覧者のブラウザに置く（`createLocalInboxDispositions`・`withLocalInboxDispositions`。段4で正本へ移す）（`story-inbox-stage1-v1`、前提台帳 D16 段1、#831）。
- 新しいexports: `./ui/inbox`、`./ui/inbox.css`。
- 左メニューは行き先そのものを小見出しで並べる。Personal Web は 会議（議事録）／プロジェクト（見出しから「プロジェクトと関係者」、目的と現状）／調べる（判断の履歴・情報と関係・人と会社・あなたの記憶）と並び、左下に「設定」を置く。領域の中のタブは、画面が2つ以上ある行き先（設定）だけに出す。共通部品 `createAreaNav` に任意の `sections`（小見出しと左下の置き場、見出しから開く画面）と `setLinks`（区画の頭に差し込む行。星を付けたプロジェクト用）を足した。`sections` を渡さない呼び出しは今のまま（`story-shell-nav-destinations-v1`、#830）。

## 0.42.0 candidate — npm公開前

- 新しい画面「あなたの記憶」（`ui/personal-memory.js`、`createPersonalMemoryUI`）。領域「情報と関係」のタブとして、本人だけに出す。一覧は種類・状態・出どころの組織・語句で絞り、詳細は本文・状態の移り変わり・出どころ・AIが使う範囲・この記憶を使った判断の順に出す。状態の記録が無い記憶は「状態の記録なし」とし、「有効」と書かない。読むだけで、編集の操作は無い。手元のWebホストは `personal-kg.jsonl` を `GET /api/personal-memory` から返し、判断の記録の個人KGの参照から使った判断を逆に引く。参照が手元の記憶のIDと一致しないときは「確認できない」と出す（`story-personal-memory-viewer-v1`、#826・#827）。
- 判断の履歴の「本人の考え」に、任意の `resolvePersonalMemory` を足す。ホストが渡したときだけ、本人に記憶の本文の冒頭とリンクを出す。渡さないとき・本人以外には、これまでどおり件数だけを出す（#827）。
- 新しいexports: `./personal-memory`、`./ui/personal-memory`、`./ui/personal-memory.css`、`./ui/personal-memory-http-port`。

## 0.41.13 candidate — npm公開前

- 新しい共通部品 `createAreaNav`（`ui/area-nav.js`）。左側は領域ごとに1行、本文の上に今の領域の画面のタブを出す。どちらも画面へのリンクで、画面のアドレスは変えない。領域のリンクは前回の画面（閲覧者のブラウザに保存）を開き、画面の件数はタブに、待っているものの件数は領域にも出す。Personal Web の左メニューをこの部品に載せ替え、見出しの区画を外す（`story-shell-nav-area-tabs-v1`、#821）。
- 世界の札に意味を添え、押すと理由と次にすることを出す。目的の行でできることを出し、「確認待ち」を誰の何を待っているかで出す（`story-world-sign-meaning-v1`・`story-objective-row-actions-v1`、#822）。

## 0.41.12 candidate — npm公開前

- 情報と関係を「調べる」画面に作り直す。一覧はその場で絞り込み、押した記録は1画面の詳細で開く。根拠と履歴は詳細の中の共通の欄（`renderEvidenceAndHistory`）に出す（`story-graph-registry-immediate-feedback-v1`、#816）。
- 情報と関係から、引き継いだ自分の分（`createOwnShareView`）と、情報の種類とつながり方の定義（新しい部品 `createGraphOntologyView`、`ui/graph-ontology-view.js`）を別の画面へ移す。記録の出典と読めない記録の案内は、記録の中へ下げる。つながりと種類の名前は日本語で出し、同じ意味のつながりは1行にまとめる（`story-graph-registry-move-ontology-own-share-v1`、#817）。
- 人と会社で、選んだ人・会社を詳細のページで開き、できる操作を見出しの下に置く。書けない閲覧者には操作を押せない状態で理由を出す（`readOnlyNote`）。名前の訂正の案内はホストが `recordFixNote` で差し替えられる（`story-people-and-companies-detail-page-v1`、#818）。
- 知識の組織全体の一覧で、経路の既存の条件を保ち、Graphの状態を日本語で出す（`story-knowledge-organization-overview-v1` AC-07・AC-08、#819）。

## 0.41.11 candidate — npm公開前

- 議事録の一覧の上に、会議名・議事録名のキーワード、期間、並べ替え（会議の日時の新旧・議事録の更新順）を足す。参加者と確認の状態の絞り込みは、その記録がある会議があるときだけ出す。ホストは `hostFilters` で自分の絞り込み（組織版ではプロジェクト）を足せる。会議を作れないときは、ホストが渡した理由を一言だけ添える。プルダウンは共通の `workspaceCombobox` を使う（`story-meeting-minutes-list-filters-v1`、#810）。
- 判断の履歴を、初めて見た人にも意味と次の行動が分かる言葉にする。開発用の表示は既定で隠す（`story-judgment-history-readable-labels-v1`、#812）。
- 判断の履歴の詳細の先頭に「判断の根拠」を置き、使った哲学・目的・世界モデルごとに、名前・使い方・判定・選んだ理由を出す。続けて「本人の考え」（個人KG）を使った・使っていない・記録なしの3つに分けて出す。名前はホストが渡す `resolveReferenceLabels` で閲覧者の権限で引き、引けないときはIDで代用しない。記録の型は変えない（`story-judgment-history-frame-basis-v1`、#813）。

## 0.41.10 candidate — npm公開前

- タスクの確認待ちに、待っている相手の人ID `waiting_on_person_id`（Graphの人、200文字以内）を任意で持たせる。待っている相手・条件の自由記述 `waiting_on` は引き続き必須。確認待ちへ移るたびに置き換え、確認待ちから出ると両方を消す。人を指定しない作成では欄を書かないので、列の無い保存先でもそのまま動く。保存先の列追加は組織側が担当する（#805）。
- 議事録から、その会議で生まれたもの・残した場所・知らせた先へ移れるようにする（`story-meeting-minutes-connections-v1`、#807）。
- 議事録の画面で、本文を Brainbase が持つ最新の版を直して新しい版として保存できるようにする。前の版は残す。議事録を作った本人が、残るものと取り消せないもの（Gitの書き出し・Slackの知らせ）を確かめてから取り下げられるようにする。`withdraw_minutes` は文書を作った本人だけを通す。ローカルのHTTPに取り下げの経路を足す。版の情報は本文の下へ移し、本文の先頭で題名をくり返す見出しは出さない（`story-meeting-minutes-edit-and-withdraw-ui-v1`、#809）。npm の 0.41.10 は #809 のマージ（9ea5345d）から公開されたため、この変更も含む。

## 0.41.9 candidate — npm公開前

- 共通部品 `workspace-kit` に、中で検索できるプルダウン（`workspaceCombobox`）を追加。候補を名前と補足で絞り込み、キーボード操作と読み上げ（combobox・listbox・aria-activedescendant）に対応し、候補が多いときは先頭だけ描いて残りの件数を伝える。候補に無い値は未選択に見せない（`story-workspace-searchable-dropdown-v1`、#804）。
- 目的と現状で、判断の哲学を「無い」と見せず、取り下げた記録で一覧を壊さない（#800）。
- 世界で押せそうな所は、行き先へ進むか、押せない理由を見せる（#803）。

## 0.41.8 candidate — npm公開前

- 知識の共通部品に、見られる範囲（全プロジェクトと組織共通）の知識・判断を所属プロジェクト付きで並べる一覧（`createKnowledgeOverviewController`）と、任意のプロジェクトの絞り込みを追加。全体の一覧は閲覧だけで、登録や改訂はプロジェクトを選んでから行う。見出しが無い記録は要旨・本文の最初の行を見出しにし、件数の上限と空の理由を分けて出す。単一プロジェクトの画面は `projectFilter` を渡さない限り今のまま（`story-knowledge-organization-overview-v1`）。

## 0.41.7 candidate — npm公開前

- 議事録の一覧を会議日時の新しい順にし、今日は Asia/Tokyo の暦日でまとめる。日時が無い会議は、使っている日付の意味に合わせて表示し、まったく無い会議は末尾にまとめる。版の画面は読み取り専用で、未選択の詳細には案内を出す。
- 未確認の最新版は「確認待ち」。古い版では最新版への案内を1回出す。編集できない案内は灰色で1回。Markdown の本文は見出しと箇条書きとして表示する。版の履歴は2行で、作成者と確認者を主体 ID で出す。予定との相互リンクは出さない。
- npm 公開後の readback は、registry のキャッシュと反映遅延に対して収束するまで待つ。認証・権限・正本データの契約は変更しない。

## 0.41.6 candidate — npm公開前

- 判断の履歴の絞り込みを共通の詳細検索パネルへまとめ、更新アイコンの隣に確認時刻を表示。履歴の詳細は右から開く共通パネルで読み、閉じると右へフェードして一覧へ戻る。
- 読み込み・取得失敗の通知を右上へまとめ、読み込み完了後は右へフェードして消す。目的と現状の取得範囲の重複注意を除き、取得失敗の理由と再試行を維持する。認証・権限・保存データの契約は変更しない。

## 0.41.5 candidate — npm公開前

- 共通部品「人と会社」に、人・会社の頭文字の印、会社の種類（顧客・協業先・提案中）のバッジ、段ごとの人数、上部の人・会社の件数と段への移動を追加。一覧の行から内部IDを外す。種類の記録が無い会社にはバッジを出さない。段の構成・並び順・書き込みの操作は変更しない（`story-people-and-companies-marks-v1`）。

## 0.41.4 candidate — npm公開前

- 判断履歴のjournal再読をキャッシュし、読み取りを並列化して新しい記録から返す。複数の判断をまとめて照合する `findByResolutionIds` と `GET /api/judgment-history/resolutions` を追加（範囲外と未存在はどちらも空）。判断履歴の画面を、一部だけ表示中・読み込み中が分かる見た目に作り直す。認証・権限・正本データの契約は変更しない。

## 0.41.3 candidate — npm公開前

- 目的・現状・確認待ち・確認日の一覧、達成条件・確認の根拠・出典を読む共通モーダルへ整理。哲学を初期展開し、世界モデルと補足説明を折りたたむ。
- 取得失敗と一部取得の通知、本人の目的の出典を保つコンパクト表示、スクロール後にふわっと消える標準スクロールバーを共通部品として追加。認証・権限・正本データの契約は変更しない。

## 0.41.2 candidate — npm公開前

- 知識の「この判断を改訂」を開いたとき、改訂の詳細と入力欄が利用可能な表示幅を使うよう共通UIのレイアウトを調整。入力内容と保存契約は変更しない。

## 0.41.1 candidate — npm公開前

- 議事録の一覧と詳細に、ホストが解決した所属プロジェクトのラベルを表示。ラベルは安全なテキストとして扱い、共有UIが所属先を推測しない。
- 会議の作成と議事録の編集の可否を画面に反映し、作成・保存・文書追加・版の確定の直前にも許可状態を再確認する。
- 一覧・詳細のリクエストを世代管理し、逆順で返った古い応答による上書きと、絞り込み後の対象外会議の詳細復活を抑止する。認証・認可と所属の解決はホストの責務として維持する。

## 0.41.0 candidate — npm公開前

- 知識の保存競合時に入力・出典・提案を保持し、最新版の確認後に明示的に再適用して保存する復旧操作を追加。
- 目的の正本の読取に `brainbase.objective-readback.v1` を追加。不完全な定義や参照先の不一致を拒否し、確認済み・取得失敗・確認できない状態を区別。
- プロジェクトの関係者の取得状態を区別し、Graph・判断履歴・議事録・世界の読取表示と再試行の案内を改善。

## 0.40.0 candidate — npm公開前

- 共通部品「人と会社」は、読み取り結果に `personProjects`（`[{ code, name }]`）があるとき、「人を加える」に「関わるプロジェクト」の選択欄を出し、選んだものを `entity.projectCode` で送る。選ばないと送らない。`personProjects` の形が正しくなければ読み取りを失敗として扱う。無いとき（手元のホスト）は選択欄も `projectCode` も出さない（`story-people-and-companies-person-project-v1`）

## 0.39.0 candidate — npm公開前

- 関係の定義に `related_to`（会社→プロジェクト、役割は関係の `role`）を追加。「人と会社」の読み取りは、会社ごとに `related_to` で関わるプロジェクトと役割、記録どおりの `orgType`・`lifecycle_stage`・`deals`、記録だけから導いた種類（顧客・協業先・提案中）を返す（`story-people-and-companies-read-v1`）
- 訂正に `create_entity` を追加。作れるのは人（`person`）と会社（`org`）だけで、理由と履歴を残し、保存後に読み戻して確かめる。同じ名前か別名の記録があれば作らず、今の記録を返す。共通部品「人と会社」は、ホストが `canCorrect: true` を渡したときだけ、人・会社を作る、所属を付ける、所属を終える（終了日）を出す。読み取りは人ごとに文字の属性 `org`（無ければ `organization`）を `orgNote` として返し、画面は所属未確認の人にだけ「記録上のメモ」として出す（`story-people-and-companies-write-v1`）
- 保守の計画の `upsert_edge` で、同じ組織の人→会社の所属（`member_of`）をプロジェクトが違っても張れるようにする。別の組織の参照・終わった記録・人以外・会社以外は今までどおり断る（`story-people-and-companies-write-v1` AC-10）

## 0.38.0 candidate — npm公開前

- Personal Web のメニューを組織版と同じ6つの領域（目的と現状・仕事・成果・情報と関係）の見出しで束ねる。画面IDと初期画面は変えない（`story-shell-nav-six-areas-v1`）
- 読み取り `GET /api/graph/people-and-companies` と共通部品 `ui/people-and-companies-view`（「人と会社」）を追加。人を所属（`member_of`）と自社から社内・社外・所属未確認に分け、自社は本人の所属がちょうど1社のときだけ決める。社内・社外の印は持たない（`story-people-and-companies-read-v1`）

## 0.37.0 candidate — npm公開前

- Taskの更新で既存の参照を保持したまま参照を追加する `source_refs_append` を追加。Unicodeを含むキーの順序だけが違う同じ参照は重複させず、同じ操作の再送では版を増やさない。置換の `source_refs` との同時指定は断る（`story-canonical-task-source-refs-append`）

## 0.36.0 candidate — npm公開前

- 議事録の文書を取り下げる `withdraw_minutes` を追加。版と本文は消さず、取り下げた人と時刻を記録する。取り下げた文書は一覧の要約から外れ、詳細では履歴として読め、新しい版の保存と確定は断る（`story-meeting-minutes-withdraw-v1`）

## 0.35.0 candidate — npm公開前

- 世界の部品に、判断のほかの待ち行列（会議の振り分けなど）の件数と降り口を受け取る `waitingQueues` を追加。件数が1以上の行列だけを「待っている」に出し、読めない行列は0件と出さない。渡されなければ今までと同じ（前提台帳P17・D9、`story-world-waiting-queues-v1`）

## 0.34.0 candidate — npm公開前

- Graphのオントロジーの公開subpath `ontology-kernel`・`ontology-registry`・`ontology-publication`・`ontology-release-trust` を追加。brainbase-unsonの実装と同じ振る舞いで、版の登録簿は渡された設定フォルダから読む（`story-ontology-kernel-registry-exit-v1`）

## 0.33.0 candidate — npm公開前

- 世界に「あなたを待っている」判断の短い一覧を追加。新しい順に最大3件、本来の質問と「判断の履歴」への降り口を出し、超えた分は「ほかN件」と数える。0件なら出さず、判断の記録を読めないときは0件とも出さない（前提台帳U2、`story-world-waiting-list-v1`）
- Graphの保守エンジン（変更計画の組み立て・適用・スナップショットの検査とハッシュ）の公開subpath `graph-maintenance-engine` と、記憶の記録を見てよい範囲の判定の公開subpath `memory-scope-policy` を追加。brainbase-unsonの実装と同じ振る舞い（`story-graph-maintenance-memory-scope-exit-v1`）

## 0.32.0 candidate — npm公開前

- 世界の部品に、夜の記憶の整理の状態と記憶の候補の件数を受け取る `memoryStatus` を追加。整理できなかった夜を目立たせ、候補があれば「候補の確認」へのリンクを出す。渡されなければ「記憶の整理：未接続」（前提台帳P18、`story-world-memory-status-v1`）

## 0.31.0 candidate — npm公開前

- 判断の解決のエラーの型・正規JSON（キーを符号位置の順に並べる）・要求digestの公開subpath `judgment-resolution-contract` を追加。brainbase-unsonの判断のサービスと同じ実装で、判断Hookの同じ写しもここから読む（`story-judgment-resolution-contract-exit-v1`）

## 0.30.0 candidate — npm公開前

- Personal Webのナビの「今日」を「判断の履歴」（画面ID `value-proofs`）に改め、組織版と表示語をそろえる。古い `#today`・`#today?decision=<id>` は同じ判断へ転送する（前提台帳U1）
- 世界の部品に、判断を開くリンクの行き先を差し替える `judgmentHref` を追加。既定は `#value-proofs?decision=<id>`

## 0.29.0 candidate — npm公開前

- 所有repoへのチームの文書の書き込みの検査と読み戻しの照合（`canonical-document-writer`）、知識の取り込みの提案と下書きの回答の検証（`knowledge-capture-preview`）、会議ソースのカタログ（`meeting-source-integration-catalog`）の公開subpathを追加。brainbase-unsonの部品を処理を変えずに移したもので、Node.jsの標準モジュール以外に依存しない（`story-document-and-meeting-source-exits-v1`）
- 会議ソースの接続ごとの同期で、期限の切れたアクセストークンをrefresh tokenで更新するよう修正。これまでは更新せずに同期が失敗していた（`meeting-source-connection`）

## 0.28.0 candidate — npm公開前

- 知識を探す正本（Graph・所有repo・チームのDrive・個人KG・作業場）を内容の種類と相手から決める部品の公開subpath `knowledge-resolution-service` を追加。brainbase-unsonの部品を処理を変えずに移したもので、外部サービスを呼ばない（`story-knowledge-resolution-service-exit-v1`）

## 0.27.0 candidate — npm公開前

- Graphの埋め込みの生成（Gemini、`gemini-embedding-001:768:v2`）の公開subpath `graph-embedding-provider` を追加。brainbase-unsonの部品を処理を変えずに移したもので、APIキーを渡したときだけ呼ぶ（`story-graph-embedding-provider-exit-v1`）

## 0.26.1 candidate — npm公開前

- `brainbase_judgment_frame_record` の予測のuseに任意の `check`（falsified_if・status held/failed/unchecked・evidence）を追加。held・failedはevidence必須。予測以外へのcheckや形の崩れは `frame_check_invalid`
- 採用案が確かめて外れた予測に頼るとき `chosen_relies_on_failed_prediction` を返し、応答に採用案の予測の確認件数 `prediction_checks` を返す。記録の版は変えない

## 0.26.0 candidate — npm公開前

- 世界に任意の `businessExits(business)` を追加。都市の詳細（canvasの右端・standardのrail）と3Dなしの一覧に「この事業の道具」の欄を出す（`story-world-business-exits-v1`）
- canvasの区画の門の外に、道具ごとの駅を置く。明かり＝使える、閉じた改札＝権限が必要、霧＝未確認・読めない。駅を選ぶと都市の詳細の該当行を選び、外へは直接移らない
- 語彙に `exit_states` を追加。既定は「使える」「権限が必要」「未確認」「読めない」
- `failIfMajorPerformanceCaveat` でWebGLを作れない環境（GPUなし）では一覧で出す

## 0.25.0 candidate — npm公開前

- 新しい出口 `@unson/brainbase-mcp/meeting-source-connection` を追加。接続の記録の型（接続IDはBrainbaseが発行、秘密値を拒否）、`ConnectionRuntime` とMCP SDKで呼ぶ `NativeMcpRuntime`、接続IDごとの資格情報の差し込み口（メモリ・0600のファイル）
- 接続の確認は一覧と全文の1ページ目を実際に読み、読めたものだけを能力として返す。読み出しに1ページ目だけを読む `probeTranscript` を追加
- 接続ごとの同期。全文待ちの保留、失敗の記録、`digest` での重複防止と版、Tactiqの1時間10件の枠、止まっていた期間の取り直し。別のproviderの同じ会議は同じテナント・持ち主の中だけで候補として示す
- MCPのOAuth（RFC 9728/8414の探索・動的なクライアント登録・PKCE・token交換）を組織接続の共通部品の `providerAdapter` として差し込む

## 0.24.1 candidate — npm公開前

- 判断履歴の通常判断で、詳細取得が待機中または失敗しても一覧で取得できた当時の参照を表示し、正本の詳細取得に成功した場合は詳細の参照を優先
- 部分取得・未接続・取得失敗の通知で、判断履歴画面の再読み込み操作を内容幅で左寄せ
- npm公開、組織版の依存更新、本番反映と本人の画面確認は別途検証する

## 0.24.0 candidate — npm公開前

- 新しい出口 `@unson/brainbase-mcp/meeting-source-reader` を追加。Plaudの全文を `next_cursor` が無くなるまで、Tactiqの全文を `hasMore` が偽になるまで読み、最後まで読めたときだけ全文として返す
- 一覧はPlaudを最後のページまで、Tactiqを上限50件に達した期間を分けて取り直す。Tactiqの全文の取得枠（1時間に異なる会議10件、読み直しは数えない）を呼ぶ前に数える
- 読めない会議を、認可切れ・許可不足（Tactiqは `get_access_options` で理由を取得）・取得枠・時間切れ・生成待ち・途中停止に分けて返す。要約は全文と別の結果にする

## 0.23.9 candidate — npm公開前

- 知識・判断の一覧に種類・範囲・有効状態を添え、選択した項目の本文・出典・適用範囲・変更履歴へ進む階層を整備。モバイルには選択中の詳細へ移動する導線を追加
- 詳細・履歴の取得失敗を正本未確認として表示し、再試行を提供。確認できるまで版の変更・失効を実行できず、検索結果が空または利用できない場合は前の選択・詳細を解除
- Worldの事業・仕事・判断などで、取得できた件数を総数とみなさず、件数未確認を0件と区別。ホスト全体が利用できない理由は対象欄ごとに折りたたんで確認できる

## 0.23.8 candidate — npm公開前

- Worldの任意の全画面キャンバス表示、実データ由来の警告、右端の区画詳細、仕事に追従する詳細とキーボード・タッチ操作を追加
- 取得失敗と未確認を0件にせず、遅い応答・再読込・選択解除時の状態を保持。npm公開、利用側の依存更新、実ブラウザ確認と本番反映は別途検証する

## 0.23.7 candidate — npm公開前

- Canonical Taskに任意の `completion_contract` を追加し、ゴールと一意な条件ID・条件本文を作成・取得・更新・一覧・検索で保持する。既存のversion/CAS・冪等性・監査を適用し、空・重複・不正型・未知項目・過大入力を拒否する
- 条件別の証拠照合、完了遷移の保護、Hostの停滞・予算制御は今回の範囲に含めない。npm公開、利用側の依存更新、実行中のHostでの確認は別に実施する

## 0.23.6 candidate — npm公開前

- 判断履歴の取得済み件数と全件数を区別。全件取得と有効な総数を確認できた場合だけ全件数を表示し、検索結果・ページ分割・総数不明の空応答も区別

## 0.23.5 candidate — npm公開前

- 明示的なprivate Philosophyの現在・履歴に保存されたowner ACLを読み取りへ適用し、呼び手を所有者として投影する問題を修正
- 同じowner、private ACL、空の追加reader/writer、正確なversionとproject適用を検証する共通Graph writer契約を追加。ACLのない既存の哲学は互換を維持

## 0.23.4 candidate — npm公開前

- 判断履歴へ、呼び手が明示した公開用の要約と理由を受け付ける厳密な入力契約を追加。公開用digestを返し、回答・ツール出力・内部推論から公開内容を生成せず、全体digestにも公開入力を含める

## 0.23.3 candidate — npm公開前

- 通常の判断履歴を共通契約から読み取り、参照・行った判断・実行結果を期間と検索で確認できるAPIとUIを追加。未接続・取得失敗・確認済みの空を区別して表示

## 0.23.2 candidate — npm公開前

- Graph本文を読む公開field pathとして`content`を案内し、`body`はソース投影が明示的に公開する場合だけ指定するよう、知識検索の説明とschemaを修正

## 0.23.1 candidate — npm公開前

- 初回取得前に検索時間予算を消費する不具合を修正。最初の有効な取得予約から計測し、保存再開でも予算を保持する
- 期限切れの予約を結果不明として残し、遅延結果による終端再開を防止。旧状態の互換と有限Stopを維持する

## 0.23.0 candidate — npm公開前

- 判断の枠組みの本文取得APIを既存の `@unson/brainbase-mcp/judgment-frame` に追加。catalogのdigest、参照、本文の版・digestを照合し、本文不足や不明な参照を拒否する
- 公開APIの追加のためminorを更新。世界モデル・目的・哲学の選択と適用が適切かどうかは、実例による検証が必要

## 0.22.6 candidate — npm公開前

- 目的・哲学・世界モデルを項目別にまとめる共通表示を追加。所属は項目に添え、同じ範囲・ID・版・digestの組織共通記録は一度だけ表示
- 全体表示では目的を選ぶと詳細を開き、同名IDの選択と変数参照を元のcatalogごとに分離。取得失敗を0件にせず、取得済み範囲を明示

## 0.22.5 candidate — npm公開前

- Graph Objective保存の未接続部分に、ホストの正規草案writerを渡せる接続口を追加。private ACL・草案限定・CAS・同一transaction内の版とdigestの読戻しを維持する。ホストでは一般Graph読取経路のACL分離も確認してから有効にする
- 評価期間が空の草案保存、保存の連打、キャンセルや選択変更後の古い非同期結果を修正
- 公開前の依存監査で検出したGHSA-6qxp-vccf-f47hに対応し、MCP SDKの最低版を修正済み1.31.0へ更新

## 0.22.4 candidate — npm公開前

- 選択済みプロジェクトの詳細・補足情報を一覧と並行して読み、一覧で対象を確認してから表示するようにした。一覧の失敗・対象不在・選択変更では古い読み取りを適用しない。全表示3秒以内の本番確認は組織版への反映後に行う

## 0.22.3 candidate — npm公開前

- 世界の区画で、大通りが庁舎前の広場の下で重なってちらついていたのを直した。大通りは広場の手前で止め、区画が多くても最初の列の現場と通りの看板が広場にかからないようにした

## 0.22.2 candidate — npm公開前

- 世界の画面が、イベントの登録口を持たないdocumentでも初期化できるようにした（0.22.1で入った、タブから戻ったときの読み直しの登録が初期化を止めていた）

## 0.22.1 candidate — npm公開前

- 世界の区画に入ると、この閲覧者が前回その区画を見たときからの変化を街の言葉で出し、変わった区画に光の柱と輪を立てるようにした。完了や着工は建物が地面からせり上がり、後退した変化は灰色で出す。前回の状態はブラウザにだけ覚える
- 区画を開いたまま別のタブ（タスク画面など）から戻ると、仕事を読み直して変化を返すようにした
- 完了して出典・成果の記録がある仕事を本設の建物、記録の無い完了をプレハブとして描き、本設の建物の数で区画が更地・村・町・街・都市と育つようにした。右の欄に段階、本設とプレハブの数、次の段階までの軒数を出す

## 0.22.0 candidate — npm公開前

- 会議・議事録・版・確認を、Google カレンダーやGitHubなどの外部連携なしで扱い、会議一覧、本文、版履歴、確認状態をOSSの共通画面から読み戻せるようにした
- Brainbase内保存と会社が選んだ外部保存先を同じ会議・議事録として扱う保存契約を追加し、保存先の識別子、版、digest、権限、保持、編集責任を分けて管理する。外部保存先の接続や会社ごとの配置はホストへ委譲する
- 議事録の特定版から判断・Task候補と採用対象を辿る系譜を追加し、訂正版の影響、取得不能、権限不足、digest不一致を現在の認可で確認できるようにした

## 0.21.2 candidate — npm公開前

- 世界の画面で、何も選んでいないときの右の欄に事業ごとの「区画に入る」ボタンを要確認の多い順に並べ、都市の名札からも区画に入れるようにした。名札や建物にマウスを乗せると「区画に入る ›」と出る
- 区画の中を全体図と同じ景色の部品（時刻で変わる空と光、まだらな芝、角の丸い敷地、歩道と中央線のある道路、街灯、木、窓の描かれた外壁と夜の窓明かり）で描くようにした。部品は新しい `ui/world/world-scenery.js` に置き、全体図と共有する。組織版などのホストは、このファイルも配信する必要がある

## 0.21.1 candidate — npm公開前

- 判断への適用条件が記録されていない旧形式の哲学を判断用一覧から除き、「目的と現状」の取得失敗を解消する。元の記録と個別取得の厳密な検証は維持する。

## 0.21.0 candidate — npm公開前

- 世界の都市を選ぶと区画の中へ入り、事業の仕事を通りに面した現場として描くようにした。業務の状態と、記録から把握できていないこと（担当の未接続・出典リンクなし・成果物の記録なし・見直し予定超過）を分け、記録された関係・推定した関係・読めなかった関係を別の線で描く
- タスクに「何のための仕事か」の短い言葉 `purpose_label`（1行30文字以内、空で解除）を持たせ、区画を言葉ごとの通りに分けた。ラベル無しの作成では欄を書かないので、列の無い保存先でもそのまま動く。保存先の列追加は組織側が担当する

## 0.20.0 candidate — npm公開前

- プロジェクト概要の共通UIを、「このプロジェクトについて」→「次に確認すること」→「プロジェクトに直接紐づく資料」→「関連資料」の順で表示するよう拡張した。直接・関連の関係、本文取得済み・未取得、確認済みの空・取得失敗を区別する。`@unson/brainbase-mcp/ui/project-overview` の公開口を追加するためminorにした。組織版の認証・許可範囲とGraph投影は組織側が担当する

## 0.19.0

- 選んだ範囲の目的・保存時点の現状・哲学・世界モデルを読む共通表示を追加。未確定・未検証・取得失敗を区別し、多数の世界モデルは検索とページ分けで確認できる。共通UIの公開口と読み取りAPIが増えるためminorにした。観測実績・判断記録への接続は今回の範囲に含めない
- npmの配布物と公開元commit、`latest`、正式なGitHub Releaseを照合し、独立したregistry consumerで確認。一時公開タグの削除だけはregistry権限エラーで未完了。配布証跡は[現在の状態](/guide/status)を参照

## 0.18.1

- プロジェクトワークスペースの余白、文字の強弱、境界線を整理し、組織版のシンプルなデザインに合わせる。package stylesheetの公開口は既存のまま。公開APIの追加・変更はないためpatchにした

## 0.18.0

- 保存された判断を、使われた参照・行った判断・実行・結果の履歴として読み返せるUIを追加。期間と検索で絞り込み、取得できた範囲と未接続・取得失敗・確認済みの空を区別して表示する

## 0.17.1

- プロジェクト一覧・詳細で指定したプロジェクトが一時的に一覧に無い場合、先頭の別プロジェクトへ切り替えず、指定した識別子の未検出状態を保つ。プロジェクトの識別子と表示内容の取り違えを防ぐ

## 0.17.0 candidate — npm公開前

- プロジェクト一覧・詳細のアイコン表示と、PNG/JPEG/WebP画像の登録・変更・削除を追加。共有部品 `@unson/brainbase-mcp/ui/project-icon` を公開し、組織版にも同じ表示と画像検証を提供する。画像は256 KiB以下に制限し、未登録時は名前の頭文字を表示する。公開の関数と出口が増えるためminorにした

## 0.16.0 candidate — npm公開前

- 検証用の経路C1を外す。`web:serve --organization-graph` / `--organization-web`、本人のトークンで組織のGraphを読む `createOrganizationGraphSource`、ホストの組織モード（状態の `organization_graph`、`readGraph`、訂正の403）、メモリ上の読み手 `openInMemoryGraph`、OSSホストの `organization-judgments`、Personal Webの組織版へのリンクを消す。組織版が使う `projectOrganizationWorld` と記録の写し方は残す。公開していた出口を消すのでminorを上げた

## 0.15.7 candidate — npm公開前

- 世界の描画の品質を上げる。地面・海・山を頂点の色で塗って絵柄の繰り返しによる縞を無くし、窓を壁だけに付け、種類ごとの建物（塔・館・ドーム・事務所棟）、家、公園、街区、道、木、夜の光だまり、奥の雲を作り込む。データとの対応（形＝種類、高さ・明かり＝最近30日の動き）と応答の形は変えないので、patchにした

## 0.15.6 candidate — npm公開前

- 世界に景色（陸・海・山並み・林・畑・噴水・並木と街灯）と時刻に合わせた空を加え、完了した案件を記念の公園として描く。前回開いた時刻をブラウザに覚え、それより新しい決定・判断の場所に光の印を出す。`world-placement.js` に `skyAt` と `changesSince` を加えた。応答の形は変えないので、patchにした

## 0.15.5 candidate — npm公開前

- 世界の都市を、広さ＝進行中の案件の数、高さと窓の明かり＝最近30日の動き（決定と判断）で描く。`WorldBusiness` に `activity`（30日の決定件数と最新の決定日）を加え、決定は組織Graphの範囲コードか手元Graphの `governs` で事業に結び付ける。組織Graphの決定の `decided_at` を手元の形へ運ぶ。応答への項目の追加だけで既存の項目は変えないので、patchにした

## 0.15.4 candidate — npm公開前

- 世界の画面で、案件が1〜3件の事業の区画が都市の中央（目印の場所）にしか取れず、描画が例外で止まって以降の事業も描かれなかった。区画の置き場は足りるまで格子を広げて取る（`districtLots`）。公開の口・応答の形は変えない修正なので、patchにした

## 0.15.3 candidate — npm公開前

- 世界の画面を組織版でも同じ部品のまま載せるため、`@unson/brainbase-mcp/world` を公開し、組織のGraph APIのプロジェクト・用語の記録から世界を描く `projectOrganizationWorld` を加える。画面の `createWorldView` には、プロジェクトを開く行き先をホストが渡す `projectHref` と、判断の記録が未接続（`judgment_journal_not_connected`）であることの表示を加える。既存の口・応答の形は変えない追加なので、patchにした

## 0.15.2 candidate — npm公開前

- Canonical Taskのpolicy指定storageScopeを、repositoryの全操作、主体と操作キーのclaim、競合の読み戻し、監査、準備済みdeleteの再実行に渡す。scopeを省略したlocal-first consumerの契約を保持する互換修正なのでpatchにした。組織の認証とSQL predicateはホストが担当する

## 0.15.1 candidate — npm公開前

- `knowledge-continuation` の `prepareKnowledgeAction` は、質問を `required_fields` と同じく初回の有効な取得計画で固定する。Hostが最初に持つ依頼文との一字一句の一致は求めない。初回のfinishは必ず拒否し、固定もしない。固定後の変更は引き続き `question_changed`、空の質問は `question_invalid`、不正な `attempt_id` は `attempt_id_invalid` で拒否する
- `recordKnowledgeResult` は、試行をその呼び出しの `attempt_id`（無ければtool ID）で識別する。finishの `field_evidence` はこの値でreadの試行と照合する
- `knowledge-lookup` のfinish応答の `missing_fields` を、`reference_ids` の中で根拠を挙げていない必須欄にした。状態のキーや結果の種類は増やしていないので、patchにした

## 0.15.0 candidate — npm公開前

- 草案を採用するMCPのtool `foundation_adopt`（`foundationAdoptionTools`・`handleFoundationAdoptionToolCall`）を `@unson/brainbase-mcp/foundation-authenticated-tools` に追加。確かめた版とdigestで `POST /api/company-os/foundation-adoptions` を呼び、応答が次の版でなければ成功にしない。公開の関数が増えるのでminorにした

## 0.14.0 candidate — npm公開前

- Foundationの草案の採用 `validateFoundationGraphAdoption` / `normalizeFoundationGraphAdoption` を `@unson/brainbase-mcp/foundation-graph-write` に追加。確かめた版とdigestが今の版と同じ、持ち主以外、判断と評価の検査を通る草案だけを、中身を変えない次の版（approved・ontology・draft/judgment/evaluation）にする。公開の関数が増えるのでminorにした

## 0.13.0 candidate — npm公開前

- 問題のスナップショットを作って読み戻すHTTPの入口 `@unson/brainbase-mcp/judgment-problem-snapshot-http` を追加。`POST /judgment-problem-snapshots` で保存して受領を返し、`GET /judgment-problem-snapshots/{snapshot_id}` で今の参照で照合して読み戻す。主体と参照の照合はホストが渡す。公開の出口が増えるのでminorにした

## 0.12.0 candidate — npm公開前

- 共通昇格処理 `@unson/brainbase-mcp/knowledge-promotion` に、本人が個人KG v1の記憶を撤回したときの共有の取消（`withdrawPersonalShares`）を追加。審査待ちの申請を「取消済み」（`source_withdrawn`）にし、承認済みの事実は組織のGraphで撤回済み・検索対象外にする。状態に`source_withdrawn`が増えるため、申請の状態を厳密に検査している利用者は対応が必要。0.11からのminorにした

## 0.11.0 candidate — npm公開前

- 実行開始に「登録」（`register`）と「作用結果の報告」（`reportEffect`）を追加。登録は検査・予約の開始印・許可の発行までを行い、状態`registered`を返す。外部作用の結果は作用を持つ側が同じ実行IDで報告する
- 実行の帰属（本人のみ、本人の代行サービス、サービス自身、委任、相関ID）を、hostの信頼済み文脈からだけ受け取り、検査・許可・記録へ残す
- 実行記録の保存先を`ExecutionIntentStore`として差し替え可能にする。既定はこれまでのsidecar
- HTTPホスト向けの小さな共通部品`@unson/brainbase-mcp/server-support`（`AppError`・`ErrorCodes`・`asyncHandler`・秘密を隠すJSON logger）を追加。組織やテナントの概念を持たない
- 実行記録の状態に`registered`が増えるため、実行記録の応答を厳密に検査している利用者は対応が必要。0.10からのminorにした

## 0.10.15 candidate — npm公開前

- 判断の枠組みのMCPツール `brainbase_judgment_frame_catalog`・`brainbase_judgment_frame_record` を `@unson/brainbase-mcp/judgment-frame` に追加（Graphの読み方は呼び出し側が差し込む）
- 読み取りの失敗・例外・上限いっぱいの応答は、空や短い一覧ではなく失敗として返す

## 0.10.14 candidate — npm公開前

- 判断の枠組みの共通部品 `@unson/brainbase-mcp/judgment-frame` を追加（一覧の組み立て・モデル向けの表示・記録の構造照合）
- 置き換え済み・無効の記録と、元の哲学を言い直しただけの分解草案は一覧から理由付きで外す。草案・未検証はラベルとして残す
- 目的が無いまま選ぶとき、選んだ案が哲学に反する・緊張するときは、人間に戻す印を返す

## 0.10.13 candidate — npm公開前

- `brainbase_knowledge_lookup` の `next_action` を、種類ごとに項目・必須項目を宣言する形へ変更。分岐の外の項目を表示しないエージェントでも、読み取り（`entity_id`・`entity_type`）と完了の宣言（`status`・`field_evidence` など）を書ける
- 受け付ける値と検証処理は変更しない

## 0.10.12 candidate — npm公開前

- 個人KG v1の共有（本人承認→組織レビュー）と組織候補（組織内承認）を同じ処理で組織のGraphへ渡す共通昇格処理 `@unson/brainbase-mcp/knowledge-promotion` を追加
- 本人の承認が無い共有、組織の承認が無い登録、却下後の承認、古い版の登録を止め、承認の種類・元・受領記録・知識イベント・Graphの系譜を残す
- 保存、元の読み取り、知識イベント、Graph、組織の審査規則は差し込み口とし、無ければ止まる

## 0.10.11 candidate — npm公開前

- ローカルWebホストに、名前空間で分離した私有画面・静的資産・APIを登録できる拡張口を追加
- 既存ホストのループバック接続、認証、CSPを拡張にも適用し、拡張の画面IDと資産を検証
- 医療固有の画面・データ・判断は公開packageに含めない

## 0.10.10 candidate — npm公開前

- プロジェクト概要のタスク・判断・知識・用語集を区分ごとの入口へ整理し、長い本文を概要から除く
- 区分ごとに最大16件ずつ表示する一覧、検索・絞り込み、項目詳細と一覧への復帰を追加
- 読み込み中、取得失敗、未接続、未確認を区分ごとに区別する

## 0.10.9 candidate — npm公開前

- プロジェクト内のタスク行を全体のタスク一覧と同じ表示に揃え、名前・担当者・期限・状態を一覧で確認できるようにする
- 名前からタスク詳細を開けるようにする

## 0.10.8 candidate — npm公開前

- プロジェクト画面の配色、見出し、指標、一覧を共通デザインに合わせる

## 0.10.7 candidate — npm公開前

- プロジェクト概要で取消済み・完了済みの仕事を「今日」の対象から除外
- 総数が未取得の場合は表示中の件数と総数未確認を区別

## 0.10.6

- プロジェクト個別ページを概要、仕事一覧・詳細、記録詳細へ分け、多件数を個別画面で確認できるようにする
- 概要では優先する仕事、変化、最近の記録、関係者の情報階層を明確にする
- Sigma.jsのGraphと実IDに基づく記録への遷移を維持し、未取得・失敗・0件を区別する

## 0.10.5 candidate — npm公開前

- Graph HTTP adapterから目的の一覧・詳細・版指定・readinessを読み取れるように修正
- 認証済みの本人・組織・選択プロジェクトと、現在のGraphの閲覧権限を維持
- 履歴・版・参照先プロジェクトの不整合を空結果として返さず、取得失敗として扱う
- 0.10.4の公開subpathを維持した修正

## 0.10.4 candidate — npm公開前

- 先に取得したタスク・知識を読み込み中のスケルトンより前に表示
- 概要では補足情報を目的・関係者の直後へ配置し、後着更新でも表示順とグラフ状態を維持
- 0.10.3の公開subpathを維持した修正

## 0.10.3

- プロジェクトの読み込み中に、目的・関係者・判断などの欄をスケルトンで表示
- ホストが先に取得したタスクや知識を、ほかの読み込み完了を待たずに順次表示
- 補足情報の更新中もグラフのタブ・選択・表示位置を維持し、失敗した欄と読み込み中の欄を区別
- 0.10.2の公開subpathを維持した修正

## 0.10.2

- Sigma.jsの密集グラフで、選択した点だけ名前を常時表示し、近傍と線のラベル重なりを抑制
- 多数の近傍を複数の輪に分散し、点の大きさを制限
- 関係探索で取得した別プロジェクトの判断を、元のプロジェクト概要へ混入させない
- プロジェクトを選択した直後に個別ページの見出しと読み込み状態を表示し、Graphの一覧・詳細を後から読み込む
- 一覧や詳細の遅い応答が別プロジェクトの表示を上書きしないようにする
- 0.10.0の公開subpathを維持した修正

## 0.10.0

- npm registry、gitHead、fresh install、GitHub Releaseのreadbackを完了した公開版

- プロジェクトの目的、扱う対象、用語、関係者、タスク、判断、根拠をまとめてたどる共通UIを追加
- Sigma.jsによる2Dグラフと、選んだ記録の詳細・関係・出典を表示。任意の型と関係を保持
- 取得できない情報と確認済みの空状態を区別し、未決の判断や待ちをデータなしに作らない
- 組織版が同じUIを利用するため、project-workspace、project-graphと関連assetsの公開subpathを追加
- 0.9.0の公開subpathを維持した機能追加

## 0.9.0

- npm registry、dist-tag、`gitHead`、integrity、fresh install、GitHub Releaseのreadbackを完了した公開版
- Mana委任UI（`ui/outcome-mana`、`ui/icons/mana`）と公開subpath（`./ui/outcome-mana`、`./ui/outcome-mana.css`、`./ui/icons/*`）を削除し、組織版の画面へ移した。公開subpathを外す互換を壊す変更のため、0.8.0からのminor
- そのほかの0.8.0公開subpathを削除・変更せずに維持
- 公開manualで、npm packageとGitHub Releaseの0.9.0配布証跡を表示

## 0.8.0

- npm registry、dist-tag、`gitHead`、integrity、fresh install、GitHub Releaseのreadbackを完了した公開版
- `brainbase web:serve`で、今日、目的と現状、Graphの画面を1つのローカルWebホストに載せる
- 手元のGraphを理由と履歴つきで訂正する処理と、変更されないGraphの版の読み取りを追加
- 判断価値記録の一覧、本人の評価、引き継いだ経験・根拠の層、委任の地図を追加
- 根拠を保ったまま知識の検索を続ける処理（knowledge continuation / knowledge lookup）を公開subpathへ追加
- Foundation草案をGraphへ渡す共通の書込契約と履歴SQLを追加
- 組織版と共用するUI部品、見た目の定義、ホストの拡張点を追加
- `brainbase graph:bundles`、`brainbase memory:list`、`brainbase memory:register`を追加
- Graphの束の関係IDと埋め込みの生成を公開subpath（`canonical-graph`、`embedding-provider`）へ追加
- 0.7.0公開subpathを削除・変更せずに維持
- 公開manualで、npm packageとGitHub Releaseの0.8.0配布証跡を表示
- 0.8.0公開後の配布状態に合わせ、公開manualの状態表示を現行化

## 0.7.0

- npm registry、dist-tag、`gitHead`、integrity、fresh install、GitHub Releaseのreadbackを完了したCompany OS公開版
- Company OSのObjective、Variable、Model、Constraintを扱うversioned ontology foundationを追加
- 判断時の目的・前提・権限を固定するProblem Snapshotと、下位判断を組み合わせるDAG compositionを追加
- problem candidateの選択、evaluation、learning adoption、前提変更のimpact reviewを追加
- resource reservation、execution authority、durable wait、historical judgment viewと既存記録adapterを追加
- 匿名ホテルfixtureでCompany OSの目的・世界モデル・判断・評価を一周する共通契約を追加
- 0.6.0公開subpathを維持し、追加subpathを同一tarballから利用できる公開版へ更新
- 公開manualで、npm packageとGitHub Releaseの0.7.0配布証跡を表示
- 0.7.0公開後の配布状態に合わせ、公開manualの状態表示を現行化
- 狭いデスクトップとモバイルで、heroの本文・画像・CTAが重ならない表示へ調整
- Organization先行案内に、公開OSS版との違い、非公開検証中、未完成の範囲を追加

## 0.6.0

- outcome knowledgeとManaの共通UIをOSS packageへ移し、Organization版が公開subpathから利用できる境界を追加
- 共通UIのJavaScript、CSS、icon assetsをnpm packageへ同梱
- OSS、Organization、顧客設定repoのUI所有原則を文書化し、同じUIの二重実装を禁止
- package consumer contractと共通UIの振る舞いを検証するtestを追加

## 0.5.0

- Graphの候補発見、関係探索、根拠取得を行うportableな検索と、任意の埋め込み接続を追加
- OSS Graphを設定済みの組織サービスへ明示的に移行・検索する接続境界を追加
- content-addressedなJudgment DAG run artifactの保存と検証付き再読込を追加
- 過去runのreplay、outcome attachment、version間evaluationのprimitiveを追加
- 判断が生んだ変化を機械可読に表すvalue-proof contractとrendererを追加
- npm tarballをfresh consumerから利用し、公開subpathとartifact contractを検証

## 0.4.1

- production-safeなAutonomy Gate canaryを追加

## 公開サイト更新（0.4.x期間）

- 公開コピーを「自分の判断力を、ひとり分で終わらせない。」へ更新
- OSS版の中心価値を、資料検索や説明削減ではなく、本人の判断による壁打ちの深掘りと複数AIへの判断共有へ変更
- 「頭のいい自分を、壁打ち相手にも、実行部隊にも。」を体験コピーとして追加
- 自分らしさと判断品質を薄めず、調査・設計・執筆・開発を並列に進められる価値を具体化
- Google Driveなどの資料連携との違いはメイン訴求から下げ、「共通の資料室」と「共通の判断OS」の違いとして本文で説明
- Brainbaseはエージェントを増やす製品ではなく、Codex、Claude Code、Manaなどの対応エージェントへ同じ判断を渡す基盤だと明示
- 主CTAを「自分の判断を1つ、AIへ渡してみる」へ変更
- 現行OSSのローカル優先・単一所有者向け価値を、組織版の将来価値より先に説明
- 個人で判断基盤を育て、権限・承認・例外・監査が必要な段階でOrganization / Enterpriseへアップグレードする経路を追加
- 人間が目的・判断基準・委任範囲を決め、AIが探索・反証・承認範囲の実行を担う境界を明示
- Judgment DAGの利用者向け説明とReleased / Develop / Plannedの状態ページを追加
- `public-message.json`からREADME、manual、Core Philosophy、agent instructions、package descriptionを同期
- Brainbase Graphのsnapshot hash付きcandidateから、review用PRを作るpromotion workflowを追加
- pull requestと`develop` pushでdocs check / build / smokeを行い、`main`昇格後にCloudflare Pagesへ自動deploy
- 配信後に公開URLをreadbackし、コピーとbuild SHAを確認

## 0.4.0

- Brainbaseをmemory retrievalだけでなくjudgment systemとして定義
- OSSと組織版で共有するJudgment DAG architectureとroadmapを追加
- typed DAG contract、`depends_on` mirror、layer、scope、cycle、missing dependencyのpreflight validationを追加
- 公開contract schema、fixture、source lock、digestをpackageへ同梱
- Graph v2、Ontology 2.0.0、Relation Registry、`resolve_entity`、Evidence Receiptを継続提供

`executeJudgmentDAG`のローカルrunnerは0.4.0 release後に`develop`へ追加されたため、0.4.0公開範囲と混同しません。

## 0.3.1

- 初回回答を「覚えていたこと」「つながったこと」「次にできること」の3つへ整理
- 正規Graphの事実と、回答時点で未確認の内容を分けて表示
- ID、パス、digest、tool traceなどの内部証跡を初期表示から外し、必要なときだけ確認できる構成へ変更
- 実CLI、実MCP、実Codexを使ったCycle 10で、32の合成ペルソナすべてが10分以内の初回価値と再利用意向を認識

Cycle 10は公開候補tarballと合成ペルソナによる証拠です。実際の人間、実機、支援技術、およびnpm registry公開版を使った価値認識は公開前には確認していません。

## 0.3.0

- Graph v2で人物、組織、プロジェクト、判断を安定IDのedgeで接続
- Relation Registryにより、関係名、接続可能な型、探索方向を一元管理
- Graph v1を自動更新せず、preview digest付きの`ontology:migrate`で原子的に移行
- Ontology 2.0.0を追加し、1.0.0を変更せず履歴解釈として保持
- `resolve_entity`で文章中の表現を正規entity IDへ接続し、本文を保持しないEvidence Receiptを返却
- 生成tarballを新しい利用環境へinstallし、公開CLIと実MCP readbackを検証するconsumer smokeを追加
- 候補tarballの取得から実CLI、実MCP、実Codexによる相談メモまでを51,069msで完了し、32の合成ペルソナすべてが初回価値と再利用意向を認識
- Cycle 09で既知の知識構造Major 0件、新規Major 0件を確認

Cycle 09はローカル候補tarballと合成ペルソナによる証拠です。人間の利用観察、実機・支援技術評価、npm registry版を使った利用者価値の確認は含みません。公開完了は、Actionsの成功だけでなくnpm registryのversion、`gitHead`、integrity、dist-tag、fresh install、GitHub Releaseを照合して判定します。

## 0.2.0

- 接続済みsourceを最小scopeで取り込み、候補の確認から最初の価値検証まで進めるConnected-world onboardingを追加
- 初心者向けオンボーディングで、復旧手順とMCP導入後の次行動をより明確に表示
- Codexの`UserPromptSubmit`、`PostToolUse`、`Stop`を1つのportable judgment episodeとして扱うローカルHostを追加
- 返答の先頭に、実際に参照したユーザー発言と判断結果を`🧠 判断参照:`として短く表示
- 判断証跡と実際のBrainbase MCP呼び出しを分け、検索・取得・参照先と0回だった事実を`📚` / `⚠️`で表示
- 参照元を特定できない追従依頼は成功に見せず、確認質問または警告として表示
- receipt、順序付きtool event、表示行を同じjournalに保存し、重複・競合・破損・orphan Stopをfail closedで処理
- `doctor --judgment-hooks`による3 Hookの導入検証を追加

## 2026-07-10

- 導入手順を、準備、仕事の前提、最初の価値、必要な情報源、運用開始の5フェーズへ再構成
- 重複していた概要ページを全体像へ統合
- 利用者が整理する情報と、実際の正本file構造を分けて説明
- sourceごとの対応範囲と、Skills、routine、MCPを使った運用開始手順を追加

## 0.1.0

- Brainbase VitePress manualを追加
- MCP導入、project文脈、source hearing、日次routineの初版を作成
- 既存の設計docsを公開manualのnavigationから分離
