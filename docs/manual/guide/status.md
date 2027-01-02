# 現在の状態

このページは、Brainbaseの思想、公開release、`develop`、将来計画を混同しないための境界表です。

配信中の正確なcommitは、各ページ下部の`Build <SHA>`で確認できます。

## 次期版（未公開）の破壊的変更

次期版では、Slack の文字起こしファイルを処理する公開モジュールを撤去します。公開済みの 0.52.34〜0.52.41 には変更ありません。議事録の作成は、Slack チャンネルに参加している Orca Bot に直接依頼してください。

## Candidate — v0.52.73（npm公開前）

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

## Candidate — v0.52.72（npm公開前）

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

## v0.52.71 — npm未公開

0.52.71 は npm に公開していません。公開前の試験が失敗したため、この版は飛ばします。入れる予定だった変更（#1723・#1722）は 0.52.72 に含まれます。

## Candidate — v0.52.70（npm公開前）

5 件の変更が公開に含まれます（#1708・#1711・#1712・#1720・#1701）。0.52.69 は npm に公開していないため、0.52.68 の後の変更をすべてこの版に入れます。URL・公開 export・配布ファイルの一覧・保存キーは変わりません。

- **画面の既定の文言が変わります**（#1712。登録案を作る画面の説明文と、本文の欄の補足）。この文言そのものを比べている利用側は直しが必要です。
- **知識の下書きで新しく入れた「資料種別」も保存されるようになります**（#1708）。下書きの保存で送る `source_pointer` に `kind` が付きます（例: `{"uri":"…","kind":"document"}`）。これまでは、入力しても保存の時に落ちていました。種別を入れない下書きで送る値は変わりません。`source_pointer` の形を厳しく確かめている利用側は、`kind` を受け付けるか確かめてください。
- #1708: 出典つきの下書きを開き直すと参照先の欄に `[object Object]` と出て、そのまま保存すると出典が壊れた形で送られる不具合を直しました。触っていない出典は元の値のまま送り、書き換えた項目だけを変えます。出典が複数ある下書きは、1件ずつ欄を出します。入れ子で壊れて保存された出典は、開くと正しい参照先が出て、保存すると正しい形に戻ります。読み取れない形は値を残し、画面で知らせます。画面は、利用者が開いて保存した下書きだけを直します。
- #1711: 知識の下書きの保存が競合して最新版を読み直した時、最新版の出典が画面に出ない不具合を直しました。「確認して正本へ保存」と「下書き保存」のどちらの競合でも、最新版の本文と出典、保持中の本文と出典を並べて出します。保存すると最新版の出典が置き換わる時や消える時は、それを知らせます。ボタン、操作の順番、送る値は変わりません。
- #1712: 登録案を作る画面の説明を、実際の動きに合わせました。「AIで整理」が読むのは入力した本文だけなので、「許可資料から提案を作る」という案内をやめました。出典が入っている時だけ「AIは本文だけを読みます。出典は下書きに残ります。」と出します。送る値と操作は変わりません。
- #1720: 詳細の引き出しで先頭の項目へスクロールした時、上に固定した閉じる帯の下へ項目が隠れる不具合を直しました。帯の高さ（44px）の分を空けます。高さは、新しい CSS 変数 `--bb-ws-detail-closebar-height`（`ui/brainbase-tokens.css`）で決めます。この変数が無い古い `brainbase-tokens.css` では、既存の `--bb-toolbar-height` を使います。
- #1701: 公開物の注記と `SECURITY.md` にあった固有の名前を、一般的な例に替えました。実行されるコードは変わりません。

## v0.52.69 — npm未公開

0.52.69 は npm に公開していません。公開前の試験が失敗したため、この版は飛ばします。入れる予定だった変更（#1708・#1701）は 0.52.70 に含まれます。

## Candidate — v0.52.68（npm公開前）

3 件の変更が公開に含まれます（#1687・#1697・#1699）。URL・公開 export・保存キーは変わりません。

- **画面の既定の文言が変わります**（プロジェクト画面のボタン「情報と関係で見る」→「会社の正本で見る」）。このボタンの文字そのものを比べている利用側は直しが必要です。
- **止まった保存の再開には、API 側の対応が要ります**（#1699）。下書きの取得で、保存中の状態（`status=saving`）と、保存に使ったキー（`save_idempotency_key`）・分野（`save_decision_domain`）・版（`revision`）を返し、同じキーでの保存の再送を受け付ける必要があります。組織版では Unson-LLC/brainbase-organization#3368 が前提です。これらが返らない `saving` の下書きでは、画面は保存を送らず、読み直しを案内します。
- #1687: 議事録の詳細（`createMeetingMinutesUI`）に任意オプション `readingLayout` と、後から渡す `setReadingLayout` を足しました。利用側が渡したときだけ、抜き出し付きの「議事録／文字起こし」の2タブで表示します。渡さないときの表示は変わりません。使う利用側は `ui/meeting-minutes/reading-layout.js` を配信してください。配信していないときは、警告を出して今までの詳細を表示します。
- #1697: プロジェクト画面で、利用側が `onOpenGraph` を渡したときに出るボタンを「会社の正本で見る」へ替えました。押したときの動き、オプション名、CSS クラスは変わりません。
- #1699（元 #1698）: 知識の下書きの保存が途中で止まったとき、画面を読み直した後でも最後まで保存できるようにしました。`saving` の下書きを開くと編集を止め、ボタンを「保存を続ける」1つに替えます。押すと、更新は送らず、保存済みのキー・版・分野で保存だけを送り、成功後に正本を読み戻します。普通の下書きの操作は変わりません。

## Candidate — v0.52.67（npm公開前）

1 件の変更が公開に含まれます（#1695。元の変更は #1688・#1689・#1691）。URL・公開 export・保存キーは変わりません。

- **画面の既定の文言が変わります**（「情報と関係」→「会社の正本」、人物詳細の 0 件の文言）。この文言そのものを比べている利用側は直しが必要です。URL・公開 export・保存キーは変わりません。
- #1695（元 #1688）: ローカル Web の画面名「情報と関係」を「会社の正本」へ替えました。左メニュー、見出し、一覧へ戻るボタン、ほかの画面からの案内、`brainbase web:serve` の起動時の案内が対象です。URL は `#graph` のままです。プロジェクト画面で、利用側が `onOpenGraph` を渡したときに出るボタン「情報と関係で見る」は、この版では変わりません。
- #1695（元 #1688）: 世界の画面で「世界の見方」を開いている間は、同じ左下にある「世界のいま」を隠します。閉じると、開いていた形・たたんでいた形のまま戻ります。
- #1695（元 #1689）: 人物詳細で、関わるプロジェクトをすべて読めて 0 件だったときの文言を「あなたが見られる範囲に、関わるプロジェクトの記録はありません。」へ替えました。一部を読めなかったときの文言は変わりません。
- #1695（元 #1691）: 人と会社の画面（`createPeopleAndCompaniesView`）に任意オプション `personProjectLabel` を足しました。人の一覧に出すプロジェクトの呼び方（列の見出しと各行）を差し替えられます。渡さないとき・空白のときは、これまでの文言のままです。会社の行と人物詳細の見出しには影響しません。

## Candidate — v0.52.66（npm公開前）

3 件の変更が公開に含まれます（#1686・#1692・#1694）。後方互換で、利用者操作は不要です。

- #1686: 議事録画面の共通 UI（`ui/meeting-minutes-page.js`・`ui/meeting-minutes-page.css`・`ui/workspace-kit.js`）で、続きの会議がある間の件数表示を整えました。読み込んだ件数が 0 のときは数字を出さず「読み込んだ分には 0 件、続きあり」と読み上げ、1 件以上なら「N+」、すべて読み込んだ後は正確な数を出します。今週・先週は、それより古い日時の会議が読み込まれて初めて確定とし、日時なしの会議は根拠にしません。サーバー検索中は下限値のままです。総件数が分かっているときの「すべて」の件数は正確なままです。件数の置き場所は 2 桁と「+」の幅を確保し、読み込み完了でタブや期間の位置が動きません。`workspaceTabStrip` は、最初の選択と選択が変わったときだけタブ列を横にスクロールし、390px の画面でも選択中の「すべて」タブが全部見えます。ページ自体は縦にスクロールせず、同じ選択の再描画では手で動かしたタブ列の位置を保ちます。新規ファイルの追加はなく、既存の公開 export は維持しています。
- #1692: グラフ保守の計画（`src/graph-maintenance-engine.ts` の `applyGraphOperations` / `buildGraphPlan`）で、同一組織の会社（org）から計画のプロジェクトへの `related_to` と、計画のプロジェクトから同一組織の別プロジェクトの App への `depends_on` を `upsert_edge` で張れるようにしました。どちらも Ontology 2.2.0 に既にある関係で、Ontology は変更せず、後方互換です。逆向き・他の rel_type・別組織の参照・退役済みの端点はこれまでどおり拒否します。
- #1694: 依存パッケージ `js-yaml` を 4.3.2 から 4.3.3 へ上げ（`package-lock.json` のみ、`^4.1.1` の範囲内のパッチ更新）、`npm audit --omit=dev` で報告されていた high の脆弱性 1 件（GHSA-2xrw-5p2q-h55j）を解消しました。実行コードの変更はなく、利用者操作は不要です。

## Candidate — v0.52.65（npm公開前）

2 件の変更が公開に含まれます（#1681・#1685）。後方互換で、利用者操作は不要です。

- #1685: MCP タスク作成ツール `create_task`（人向けおよびエージェント向け、`src/tools/task-tools.ts`）に、任意の依頼者 ID `requester_person_id`（`per_` 始まり）を追加しました。省略時はリクエスト本文へ含めず、形式不正な値は API 呼び出し前に拒否します。既存の入力契約（`execution_mode` を含む）は維持しています。
- #1681: 議事録画面の共通 UI（`ui/meeting-minutes.js`・`ui/meeting-minutes-page.js`・`ui/meeting-minutes/detail-view.js`）で、一覧 API の任意フィールド `total_count`（0 以上の安全な整数）から総件数を表示できるようにしました。続きがある間も「すべて」タブと件数表示（`.mp-count`・`.bb-minutes-sort-note`）に総件数を出し、未返却・`null`・不正値・読込済み件数未満の矛盾値は従来どおり「50+」と続きの注記へ戻します。取り下げ時の総件数減算と従来一覧での `hostFilters` 絞り込み判定もあわせて対応し、キャッシュ混在防止のため `meeting-minutes-page.js?capability=total-count-v1` で読み込みます。新規ファイルの追加はなく、既存の公開 export は維持しています。

## Candidate — v0.52.64（npm公開前）

4 件の変更が公開に含まれます（#1677・#1678・#1680・#1682）。後方互換で、利用者操作は通常は不要です。ただし、`ui/` のファイルを 1 つずつ列挙して自前で配信しているホストは、下記の `judgment-history/labels.js` を配信対象へ足す必要があります。

- #1682: 議事録画面の共通 UI `createMeetingMinutesUI`（`ui/meeting-minutes.js`・`ui/meeting-minutes-page.js`・`ui/meeting-minutes-page.css`・`ui/meeting-minutes/detail-view.js`）に、確認の状態を出さない表示を選べる任意引数 `hideConfirmationState`（既定 `false`）を追加しました。`true` のときだけ確認済み／確認待ちの印・操作・タブ・絞り込み・確認待ち優先の並びを非表示にし、旧 `waiting` 指定は「すべて」かつ新しい順へ戻します。省略時と `false` は従来どおりです。
- #1678: 判断履歴画面の文言・日付・ラベル変換ヘルパーを `ui/judgment-history/labels.js` へ分離する内部整理です。`ui/judgment-history.js` の公開 export と動作は維持しています。同梱のローカル Web ホスト（`src/local-web-host.ts`・`src/value-proof-review-http.ts`）の配信列挙へ追加済みです。

  - `judgment-history/labels.js`

- #1677: Antigravity 判断フック（`src/antigravity-judgment-hook.ts`・`src/antigravity-transcript-roots.ts`）で、Orca のセッション別 `agy-sessions/<32-hex>/brain/<conversationId>/.system_generated/{logs,steps}` ルートおよび `ANTIGRAVITY_APP_DATA_DIR` による最小スコープ固定に対応しました。従来の `.gemini/antigravity-cli/brain`・`.gemini/antigravity/brain` と `BRAINBASE_ANTIGRAVITY_TRANSCRIPT_ROOTS`、およびシンボリックリンク・親ディレクトリ逸脱の拒否条件は維持しています。
- #1680: 公開リポジトリの CI テストワークフロー（`.github/workflows/test.yml`）の実行ランナーを `ubuntu-latest` へ移行し、運用ガイドとランナー方針テストを更新しました。公開 API や実行時の動作には影響しません。

## Candidate — v0.52.63（npm公開前）

1 件の変更が公開に含まれます（#1675）。後方互換で、利用者操作は不要です。

- #1675: 公開共通 UI（受信箱キュー・議事録・世界画面）の表示と文言を改善しました。既存の export 名や API 契約は維持しています。

  - 受信箱キュー（`ui/inbox-queue.js`・`ui/inbox.css`）: 任意フィールド `priority`（`urgent` / `high` / `medium` / `low`）による優先度表示とグループ内ソートに対応し、「急がない」を「期限なし」、「保留」を「あとで」へ統一しました。未収集種別の注記もタブ帯横の「一部だけ」＋「?」ボタンへ整理しています。
  - 議事録画面（`ui/meeting-minutes-page.js`・`ui/meeting-minutes-page.css`）: 初回一覧の読み込み完了前にタブ件数へ `0` を仮表示しないようにしました。
  - 世界画面（`ui/world/`）: 案内文言を「AI の動き」「プロジェクト」表記へ整理し、停止状態の AI の `blocker_code` を日本語へ変換して表示する `WORLD_AGENT_BLOCKER_LABELS`・`worldAgentBlockerText` を追加しました。

## Candidate — v0.52.62（npm公開前）

1 件の変更が公開に含まれます（#1670）。後方互換で、利用者操作は不要です。

- #1670: 受信箱キューの共通 UI `createInboxQueueUI`（`ui/inbox-queue.js`・`ui/inbox.css`）で、未収集の種別があるときの注意書きを「ここに出ない種類があります」の 1 行と「?」ボタンに折りたたみました。種別の一覧と「件数には入っていません。」の説明は「?」を開いた詳細パネルに表示し、開閉状態は再描画しても保持されます。ボタンは 24px 以上でキーボード操作に対応し、API 契約は変わりません。

## Candidate — v0.52.61（npm公開前）

1 件の変更が公開に含まれます（#1666）。後方互換で、利用者操作は不要です。

- #1666: 判断 DAG の再生と版の比較に、省略可能な 3 つの機能を追加しました。使わない場合の artifact ID・outcome の ID・event set の ID・比較結果は変わりません。

  - ノードの `params`: 各ノードに JSON の設定値を持てます。runner には凍結した値を渡し、値は artifact ID に含めます。`params` を使った記録は 0.52.60 以前では読めません。
  - 割合の採点: `scoring.aggregator: 'ratio'` と `denominator_metric_id` で、合計どうしの割合を比べます。分母の合計が 0 のときは既定で失敗し、`zero_denominator_policy: 'zero'` を指定したときだけ 0 点にします。
  - 段ごとの悪化の禁止: `evaluateJudgmentDAGVersions` に `node_contracts` を渡すと、ノードごとに `pass` / `fail` / `skip` を返します。許容幅の既定は 0、観測の欠落と対象ノードなしの既定は `fail` です。判定は event set 全体の集計値で行うため、1 件ずつ確かめるときは event ごとに event set を作って評価してください。

## Candidate — v0.52.60（npm公開前）

7 件の変更が公開に含まれます（#1655・#1657〜#1659・#1662〜#1664）。後方互換で、利用者操作は通常は不要です。ただし、`ui/` のファイルを 1 つずつ列挙して自前で配信しているホストは、下記の 4 ファイルを配信対象へ足す必要があります。

- #1664: Canonical Task に実行モード契約 `execution_mode`（`agent_executable` / `record_only`、既定値 `agent_executable`）を追加しました。契約型・正規化関数・PostgreSQL スキーマ（`contracts/canonical-task/store-schema.sql`）・サービス・MCP タスクツール（`create_task` / `update_task`）で受け付け・検証・保存・更新に対応します。省略時は従来どおり `agent_executable` を維持します。
- #1655・#1658・#1659・#1662: 議事録・人と会社・判断履歴・世界の画面コードを別モジュールへ分ける内部整理です。従来の公開名と動作は維持しています。この整理で `ui/` に次の 4 ファイルが増え、うち `meeting-minutes/`・`people-and-companies/`・`judgment-history/` の 3 ファイルは同梱のローカル Web ホスト（`src/local-web-host.ts`、判断履歴は `src/value-proof-review-http.ts` も含む）の配信列挙へ追加し、`world/world-scene.js` は `src/world-extension.ts` の配信対象へ追加しました。

  - `meeting-minutes/detail-view.js`
  - `people-and-companies/directory-workspace.js`
  - `judgment-history/references.js`
  - `world/world-scene.js`

- #1657・#1663: 本番ソースファイルの行数上限を検証するラチェット検査（`npm run check:file-line-ratchet`）と高変更頻度ファイルの参考レポートを追加し、PR の CI テストワークフローへ組み込みました。公開 API や実行時の動作には影響しません。

## Candidate — v0.52.59（npm公開前）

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

## Candidate — v0.52.58（npm公開前）

1 件の修正が公開に含まれます（#1640）。後方互換で、利用者操作は不要です。

- #1640: 0.52.56 以前の画面部品を読み込んだままのタブで、議事録の画面が開かない不具合を直しました。議事録の画面は `meeting-minutes-page.js` を別名（`meeting-minutes-page.js?capability=list-count-note-v1`）で読み込み、古いタブに残った部品とは別の部品として扱います。

## Candidate — v0.52.57（npm公開前）

3 件の変更が公開に含まれます（#1629・#1637・#1638）。後方互換で、利用者操作は不要です。

- #1629: 議事録一覧の共通 UI に、オプトインのサーバー検索 `serverSearch: true` を追加しました。キーワードを `query` として一覧 API へ送り、読み込み済みの 50 件より古い会議も探せます。検索の応答は `absence_confirmed` が `false` でも受け付け、タブ・期間・参加者などの絞り込みは読み込んだ検索結果に対して画面側で適用します。指定しない、または `false` のときの動作は従来どおりです。
- #1637: `brainbase_knowledge_lookup` が、人物の案件所属（`project_memberships`）と RACI（`raci_roles`）、組織の関連組織（`related_orgs`、両方向）を返すようにしました。記録に別名がない場合の `aliases` と、別の項目名で登録された組織の本文は、不足と数えません。権限拒否やページ上限に達した読み取りは、引き続き不足として返します。人物と組織の read では、Graph API の読み取り回数が増えます。
- #1638: 受信箱の共通 UI `createInboxUI` に、最初のタブの表示名を差し替えるオプション `waitingLabel` を追加しました。省略時の表示は従来どおり `対応待ち` です。

## Candidate — v0.52.56（npm公開前）

同一 PR で 3 件の修正が公開に含まれます（#1367・#1632・#1633）。後方互換で、利用者操作は不要です。ただし #1633 により Plaud 会議ソースは、時差印のない `start_at` を UTC として扱います。

- #1367: タスクコメントの追記失敗時のフォールバック（`task_comment_unavailable`）を、読み取り時のフォールバック（`task_comments_unavailable`）から分離しました。入力検証で拒否された項目名を `TaskCommentArgumentError` の `field` として返します（未対応の入力キーやサーバー詳細は返しません）。
- #1632: `person` エンティティの `bio` と構造化プロファイル（`org`・`role`・`department`・`project_memberships` など）を `retrieval_evidence` と `brainbase_knowledge_lookup` で扱えるようにしました。`person` 以外の本文証拠判定は従来どおり厳格で、名前だけ・空の `person` は引き続き不足扱いです。`email`・`payload`・`filePath` などは公開しません。
- #1633: Plaud 会議の `startedAt` が 9 時間早く保存される不具合を修正しました。時差印なしの `start_at` を UTC として扱い（`plaudUtcOffsetMinutes` 既定 540 → 0）、`MEETING_SOURCE_LIST_REVISION` を 3 へ上げて、既存の接続は次回同期で一度だけ過去 30 日を再一覧します（取り込み済みは重複しません）。

## Candidate — v0.52.55（npm公開前）

同一 `org_id` 配下に複数の有効な RACI エンティティ（`raci_assignment`）が存在するとき、インデックス構築で重複 ID エラーとなり `list_entities` / `resolve_entity` が失敗する不具合を修正しました（#1627）。後方互換で、利用者操作は不要です。

- `GraphAPISource.convertToRACI` で、RACI の `id` に固有レコード ID（`entity.entity_id`）を優先し、空または空白のみのときだけ `payload.org_id` へフォールバックするようにしました。`org_id` は引き続き `payload.org_id`（未設定時は `entity.entity_id`）を保持します。
- `getEntity('raci', id)` は直接 ID 一致を優先しつつ、未一致時は有効な RACI のうち `org_id` が一意に一致する 1 件へフォールバックし、既存の単一 RACI 参照の互換性を維持します。
- `resolve_entity` の検索対象に `org_id` を加え、`get_context` でも `org_id` / `project_id` に紐づく RACI を全件収集するようにしました。

## Candidate — v0.52.54（npm公開前）

組織版ホストが、タスクの親子・依存を付け外しする MCP ツール `link_tasks` を公開するための契約を足しました。公開 API の削除・変更はなく、追加だけです。

- `@unson/brainbase-mcp/canonical-task-relation-tools` で、`link_tasks` のツール定義、リクエスト変換、レスポンス検証を公開します。種類は `parent`（親）と `blocks`（先に終わらせるタスク）、操作は `add` と `remove` です。
- OSS のローカル MCP サーバーのツール一覧は変わりません。Bot 用のツール許可リストにも入れていません。

## Candidate — v0.52.53（npm公開前）

非 git フォルダーで起動した Claude Code でも、判断フックを使えるようにする設定を足しました。既定の動きは変わりません。公開 API の削除・変更はなく、追加だけです。

- Claude Code 判断フック（`claude-code-judgment-hook`）の設定ファイルに、省略できる `allow_non_git` を足しました。`true` のときだけ、git の外（zip の展開先など）で始めたターンも Host へ送ります。省略時はこれまでどおり送りません。
- git の外のターンはリポジトリ名を送りません。送り先のプロジェクトは `project_code`、無ければ本人の唯一のプロジェクトになり、どちらでも決まらなければ Host の理由（`judgment_project_unresolved`）を警告に出します。
- ターンの途中で別のフォルダーや git リポジトリへ移ったときは、続きを送りません。`repositories` で対象を絞っているときは、git の外を送りません。

## Candidate — v0.52.52（npm公開前）

人と会社の画面（`ui/people-and-companies-view.js`）の「所属（会社）」で、役割が未入力の行に「役割: 未登録」を出さないようにしました。公開 API の変更はありません。

- 会社所属の役割は、登録済みのときだけ「役割: CTO」のように出します。未入力なら、ホストが `roleCode` を返すかどうかにかかわらず役割の行を出しません。理由と出典の表示はこれまでどおりです。
- 「関わるプロジェクト・役割（RACI）」の表示は変わりません。RACI の行で役割や責任範囲が欠けているときは、これまでどおり「未登録」と出します。

## Candidate — v0.52.51（npm公開前）

画面の表示を2点直し、議事録一覧に省略できる設定を2つ足しました。実行コードの変更は `ui/` だけです。公開 API の削除・変更はなく、追加だけです。

- 議事録一覧で「おすすめ」に当たる会議が0件のとき、最初の表示を自動で「すべて」に切り替えます。会議そのものが0件のときと、利用者がタブを選んだ後は切り替えません（#1614）。
- `createMeetingMinutesUI` に `initialView`（最初に開くタブ）と `onViewChange`（タブが変わったときの通知）を足しました。ホストはこれで URL とタブを同期できます。`initialView` を渡すと、上の自動切り替えは働きません（#1614）。
- 知識一覧（Directory）の列見出しと各行のセルを、読み上げソフトに表として伝えます。行の選択はタイトルのボタン1つで行い、種類の別名は表示前にそろえます。共通フィルタの選択肢は、控えめなボタンの見た目になります（#1369）。

## Candidate — v0.52.50（npm公開前）

画面の表示を4点直しました。実行コードの変更は `ui/` の表示だけで、公開 API の変更はありません。

- 判断履歴の詳細で、回答だけで終わった記録の実行状態を「実行しました」ではなく「完了しました」と出します。外部の操作が走ったように読めていました（#1606・#1609）。
- 判断履歴で、判断要約が空の記録（参照だけのターン）を、主の一覧ではなく折りたたんだ「記録の診断（判断要約なし）」に移しました。記録そのものは変わらず、選ぶと同じ詳細を開けます。そうした記録しか一致しないときは、履歴が空とは言わずその旨を出します（#1607）。
- 夜の記憶整理が `not_applicable` のとき、World の記憶状態にふつうの案内として出します（#1613）。
- スマホ幅で、プロジェクトのタブ列が折り返したときに、タブ帯の高さが戻らない表示崩れを直しました（#1612）。

このほかは単体テストの追加です（#1536・#1436・#1445・#1443・#1604・#1549・#1548・#1616）。

## Candidate — v0.52.49（npm公開前）

受信箱の「待たせている順」の形（`ui/inbox-queue.js`）を2点直しました。使っていないホストへの影響はありません。

- 行に、無くなる時刻 `expiresAt` を渡せるようにしました（任意）。その時刻以後までは「あとで」に選べません。選べる時刻が1つも無ければ、保留にできないことを伝えます。省略した場合と、`dueAt` だけの行はこれまでどおりです（#1599）。
- 送っている途中に画面を離れ、その後に失敗が分かった場合、次に開いたときに分かった理由を出すようにしました。これまでは「送った結果を確かめられていません」と出ていました（#1595）。

画面の表示も2点直しました（#1597）。プロジェクトの出典が `[object Object]` と出ることがあったのを、読める名前で出します。判断履歴で、取得済みの履歴があるのに検索の一致が0件のとき、「取得できた履歴はありません」と出ないようにしました。

このほかは単体テストの追加です（#1571・#1466・#1532・#1550・#1589・#1551）。

## Candidate — v0.52.48（npm公開前）

Judgment Host に、呼び出し側が選ぶディレクトリへ判断ジャーナルの読み書きと端末内の判断履歴の読み取りを限定する `journalScope` を追加しました（`runJudgmentHost`・`processJudgmentHook`・`readJudgmentFinalArtifact`・`createLocalJudgmentHistorySource` の任意オプション、`resolveScopedJudgmentJournalRoot` と型 `JudgmentJournalScope` を `judgment-host` から公開）。`journalScope` を省略した場合は従来のジャーナルを使います。指定した値が不正、または対象が存在しない場合は処理を止めます。フックの入力から値を取り出すことはありません。`company-os-evaluation` に、評価の記録と検証を呼び出し側のトランザクションで永続化する `createTransactionalCompanyOsEvaluationStore` と、その port 型（`CompanyOsEvaluationPersistence`・`CompanyOsEvaluationTransaction`・`TransactionalEvaluationRequest`）を追加しました。既存の評価ストアの挙動は変えていません。依存の `hono` を 4.13.18 から 4.13.28 へ更新しました（GHSA-fchq-xxfc-3c5m の対応）。リリース検証（`npm run release:validate`）は、`npm audit` の取得に失敗したときだけ最大 3 回再試行します。指摘がある場合や取得失敗が続く場合は従来どおり止まります。そのほかの変更は、単体テストの追加とテスト用スクリプトの調整です。

受信箱の共通部品に、待たせている順に並べて、その場で決められる形（`ui/inbox-queue.js`、`@unson/brainbase-mcp/ui/inbox-queue`）を追加しました。ホストが選んだときだけ使い、既存の `createInboxUI` の見た目と動きは変わりません。使い方は `docs/specs/inbox-queue.md` にあります（#1593）。

## Candidate — v0.52.47（npm公開前）

ワークスペースの共通スタイル（`ui/workspace-kit.css`）に、2 段の同意画面で使う `.bb-ws-consent*` 系の CSS クラスを追加しました。必須・任意の区画とバッジ、チェック行、アクション行、狭い画面での表示に対応します。既存のクラスは変更していません。同意の保存や判定は含まず、利用側が実装します。

## Candidate — v0.52.46（npm公開前）

人と会社の共通 UI（`ui/people-and-companies-view.js`）で、プロジェクト所属行（`kind === 'project_membership'`）に「役割: 未登録」「責任範囲: 未登録」を表示しないようにし、同じプロジェクトに有効な RACI 割当（`raci_assignment`）が 0 件のときだけ補助注記として「RACI役割: 未割当」を表示します（会社所属の「所属（会社）」ブロックは従来どおりです）。あわせて、Graph 取得（`src/sources/graph-project-roles.ts`）でプロジェクト所属の `project_memberships` から `member_of.payload.role_code` の読み取り・設定を除外し、役割・責任範囲の正本を `raci_assignment` にそろえました。

## Candidate — v0.52.45（npm公開前）

議事録に文字起こしがある場合、詳細で「文字起こし」を開くと全文を読めます。最初は閉じており、要約本文を編集しても文字起こしは本文に入りません。

## Candidate — v0.52.44（npm公開前）

画面幅が760px以下のとき、共通台帳を初めて横にスクロールすると列幅が縮み、続けて横に動かせなくなる不具合を修正しました（#1569）。画面独自のレイアウトを使う台帳の表示は変わりません。

## Candidate — v0.52.43（npm公開前）

0.52.42 の上に積む版です。

議事録の共通 UI（`ui/meeting-minutes.js`・`ui/meeting-minutes-page.js`）で、確認・取り下げ・編集・作成・一覧/詳細取得のエラー表示を生の `HTTP 409` や英語ドメイン文・エラーコードのまま出さず、何が起きて次に何ができるかを日本語で案内します。確認・取り下げ・保存の実行中は同一文書の他操作を排他的に無効化し、確認ボタンは「確認しています…」、取り下げボタンは「取り下げています…」の進行表示（`aria-busy="true"`）と二重押し防止を行います。

また、版の行の作成者・確認の段・取り下げ行の人物 ID を明示表示名・詳細応答の `actor_names`・`loadParticipantNames` から表示名へ解決し、解決できない人物 ID は「不明な人」とします。取り下げ済みの会議は一覧・件数から防御的に除外し、横一覧（`pagePresentation: 'table'`）の引き出しで唯一の議事録を取り下げた後は「会議詳細を読み込んでいます。」で止めずに引き出しを閉じて一覧へ戻します（複数議事録会議や 2 列表示では取り下げ readback を直接描画します）。既存の export・DB・認証・権限ポリシーの変更はありません。

## Candidate — v0.52.42（npm公開前）

0.52.41 の上に積む版です。

判断の分類で、モデルの解釈に read domain（`judgment_history` または `personal_knowledge`）を1つでも含むクライアントには、もう一方の read domain も Host の語句で足せるようにしました（BB-130）。read domain を含まない旧クライアントの分類は変わりません。あわせて、ターンの状態をファイルまたは HTTP で共有する非同期ポートを main へ移植しています（#1384 の main 移植、#1530）。また、Slack の文字起こしファイルを処理する公開モジュール `@unson/brainbase-mcp/slack-channel-transcript-intake` を撤去しました（#1528。上の「次期版（未公開）の破壊的変更」を参照）。DB・認証・権限ポリシーの変更はありません。

## Candidate — v0.52.41（npm公開前）

0.52.40 の上に積む版です。

人と会社の共通 UI（`ui/people-and-companies-view.js`・`ui/people-and-companies-view.css`）で、人物の省略可 `title`（肩書）をディレクトリ行・ディレクトリ検索・台帳行・詳細ヘッダー・詳細項目に表示し、人物本体の省略可 `reason`（理由）と `provenance`（出典）を詳細項目に表示します（#1495 の main 移植）。`normalizePeopleAndCompanies` と `normalizeEntityDetail` で省略可フィールドの型を検証し、空・未設定・`sourceStatus: 'missing'` は `未登録` として扱い、旧ホストの未返却時は従来表示を保ちます。既存の export・DB・認証・権限ポリシーの変更はありません。

## Candidate — v0.52.40（npm公開前）

0.52.39 の上に積む版です。

Claude Code 判断フック（`src/claude-code-judgment-hook.ts`）の `forwardedToolPayload` で、組織 MCP（`brainbase_organization`）の判断履歴参照ツール（`mcp__brainbase_organization__brainbase_get_judgment_history_record`・`mcp__brainbase_organization__brainbase_list_judgment_history`）を明示ホワイトリスト（`BRAINBASE_ORGANIZATION_FORWARDED_TOOLS`）で `mcp__brainbase__*` と同様にダイジェスト要約せず Host へ転送します。これにより、Claude Code が組織 MCP 経由で過去判断を読み出した際にも Host が `record_id` と応答メタデータを認識して `judgment_history_read` 事象を記録できます。未許可の `mcp__brainbase_organization__*` や外部 MCP ツール、一般ツールは従来どおり `{digest, bytes}` に要約します。既存の `mcp__brainbase__*` ツール動作・`PERSONAL_KG_ANSWER_RECORD_BLOCK`・DB・認証・権限ポリシーの変更はありません。

## Candidate — v0.52.39（npm公開前）

0.52.38 の上に積む版です。

議事録の横一覧（`pagePresentation: 'table'`）の引き出し（詳細・作成・編集）を「1枚の紙」にそろえます。題名・状態・日時と参加した人・版の行・本文・決定と未決の順に読め、右上は鉛筆・⋯・×が同じ大きさで並びます。⋯から管理番号（会議・議事録・版のID）をまとめてコピーできます。古い版を見ているときは本文の上の版の行が知らせになります。作成が終わると、作った会議の詳細をそのまま開きます。引き出しでない2列表示は変わりません。

共通部品に `workspaceInputMode(document)`（マウスやタッチで押したボタンに枠線を出さず、キー操作のときだけ出す）、`workspaceFormRow({ appearance: 'boxed' })`（入力欄とプルダウンを同じ枠にそろえる）、`workspaceInputFrame` の `setTools()` と `closeButton`、`workspaceActionIcon(doc, 'more')` を足します。既存のexportは変わりません。DB・認証・権限ポリシーの変更はありません。

## Candidate — v0.52.38（npm公開前）

0.52.37 の上に積む版です。

共通 UI の `workspaceLedger` で、列が2〜6の台帳に `data-cols` を付け、`:where()` で行と同じ詳細度の等幅の列幅を当てます（#1225 の main 移植）。画面ごとの列幅の指定はこれまでどおり優先されます。画面のクラスを渡さない台帳だけ、760px 以下で列を縮めずに横スクロールにします。台帳・行・右レールの区画・通知カードの `className` は前後の空白を除いて付けます。既存のexport・エラーコードは変わりません。DB・認証・権限ポリシーの変更はありません。

## Candidate — v0.52.37（npm公開前）

0.52.36 の上に積む版です。

判断履歴で、判断契約が確定しなかった通常の記録（`missing_fields` に `judgment.contract_unresolved` を含む記録）は、「判断の内容は記録されていません」ではなく「判断契約が確定しなかったため内容を表示できません」と表示します。詳細の判断の理由は「判断契約が確定しなかったため理由を表示できません。」とし、足りない項目には「判断契約の確定」を示します。要約や理由がある記録の表示は従来どおりです。

## Candidate — v0.52.36（npm公開前）

人と会社の共通 UI で、会社作成時に利用側が省略可の `companyHomeOptions` を渡したときだけ、初期値未選択の必須セレクト（`homeCompanyId`）を表示して保存先の基準組織を明示選択できるようにします（#1348）。未指定時は従来どおり表示せず、自動選択も行いません。

議事録の共通 UI で、表形式の会議作成フォームにも `createBodyLabel` を反映します（#1356）。また、`summarizeTranscript` を渡したときだけ文字起こし欄と要約生成ボタンを表示し、明示操作で要約を生成・確認後に本文へ反映し、保存時は本文（`initial_body`）と原文（`transcript`）を分けて渡せるようにします（#1357）。

世界ビューの共通 UI で、AI エージェントを丸型アバターピンとして表示し、鮮度（TTL）付きの右レール詳細と下部の集約ボタンによる一覧・要対応導線を追加します（#1364）。`WorldAgent` に省略可の `avatar_url` を追加して許可 URL の画像表示と役割色イニシャルへのフォールバックに対応し、通常ピンの名称はズーム 1.35 以上、選択中・要対応ピンは常時表示します。稼働中ピンの鮮度期限超過時は再読込なしで期限切れ表示へ遷移し、集約ボタン位置は `--bb-world-agent-cluster-bottom` で操作パネルと重ならないよう調整します。既存の export・エラーコード・DB・認証・権限ポリシーの変更はありません。


## Released — v0.52.35（npm公開済み）

判断ルール（`constraint`）は、下書き除外設定にかかわらず、採用状態（`adoptionState`）が `approved` または `active` のものだけを一覧と本文読取の対象にします。`foundation` 形式と直下の形式のどちらでも、未採用のルールは件数やカタログのダイジェストに影響しません。哲学・目的・世界モデルの扱いは従来どおりです。

## Released — v0.52.34（npm公開済み）

Slack に投稿された文字起こしファイルを処理する公開モジュール `@unson/brainbase-mcp/slack-channel-transcript-intake` を追加します。`.txt`、`.vtt`、`.srt`、`.docx` に対応し、入力と DOCX の本文 XML はそれぞれ 2,000,000 バイトまでです。

`prepareSlackChannelTranscript` にファイル名、データ、投稿日時、プロジェクトコードを渡すと、会議名、会議日（日本時間）、正規化した本文とその SHA-256 を取得できます。Slack からのダウンロード、会議の保存、返信の送信は呼び出し側で行います。

## Released — v0.52.33（npm公開済み）

判断カタログと本文読取で、哲学・目的・世界モデルに加えて判断ルール（`constraint`）を扱います。Graph の `foundation.condition` と直下の `condition` の両方に対応します。下書きを除く設定では採用状態が `approved` または `active` のルールだけを対象とし、退役・置換済み・却下・無効のルールは除外します。

`judgment.frame` に加えて `judgment.frame.constraint` を宣言したクライアントには4種を通知します。従来のクライアントには引き続き3種を通知し、既存の受領記録も検証できます。独自ホストでは `loadRecords` で `constraint` を取得できるようにしてください。

## Released — v0.52.32（npm公開済み）

0.52.31 の上に積む版です。0.52.23 で出す予定だった候補（#1324）を、main に先に入った 0.52.31 の次の番号で出し直します。

人と会社の人物詳細で、組織版ホストが閲覧者の権限で絞り込んで返す省略可の情報を描けるようになります。人物の `member_of` を相手の種類で分け、会社への所属だけを「所属（会社）」と「所属を終える」の対象にし、プロジェクト宛ては「関わるプロジェクト」に出します。省略可の `projectRoles` / `projectRolesStatus` で、閲覧できる案件の役割（RACI）・責任範囲・理由・出典を出し、記録の無い項目は「未登録」、一部を読み取れなかったときは 0 件に見せずにその旨を出します。省略可の `viewerRelation` で、閲覧者と対象の人が共有する閲覧可能な案件と両名の役割を 5 つの状態に分けて出し、人と人の直接の関係は出しません。辺の `reason` と出典の `sourceStatus` も出し、出典は許可したキーだけを文字として出します（URL は `http:` / `https:` のみで、リンクにはしません）。部品は認可を行わず、受け取った結果だけを描きます。これらの項目が無い旧応答では従来どおりに描きます。一覧の列、書き込みの操作、CSS は変わりません。既存のexport・エラーコードは変わりません。DB・認証・権限ポリシーの変更はありません。

## Candidate — v0.52.31（npm公開前）

0.52.29 の上に積む版です。0.52.30 は別の候補（#1344）に予約されています。

onboarding で承認して Graph に登録した事実は、本文を `fact` 欄に持ちます。これまで `get_entity` の監査・`search`・所属の根拠は `fact` を本文として読まず、空でない事実でも `evidence_status: missing` を返していました（BB-241、develop #1345 の main 移植）。本文として読む欄（`BODY_EVIDENCE_FIELDS`）の最後に `fact` を足し、空でない文字列の `fact` を本文と見なします。空欄・空白だけ・文字列以外の `fact` は従来どおり missing です。根拠の判定（`source_status`）は変えません。`fact` は根拠に数えず、onboarding の `evidence_ids`・`evidence_ref`・`source_event_ids` も根拠の欄ではないので、onboarding の事実の `source_status` は missing のままです（出典は UNS-17634 で別に扱います）。既存の `content`・`statement` などの読み方と、`onb_onb_cand_` で始まる ID は変わりません。DB・認証・権限ポリシーの変更はありません。

## Candidate — v0.52.29（npm公開前）

0.52.28 の上に積む版です。0.52.25 で出す予定だった候補（#1327）を、main に先に入った 0.52.28 の次の番号で出し直します。

ADR-003 D1 の旧 Host 撤去に向けて、MCP サーバーの組み立てと HTTP 起動に注入口を足します（develop #1301 の main 移植）。`createServer` は `auth`（認証済みの呼び出し元）、`organizationTools`（組織側のツールの一覧と呼び出し）、`graphScope`（Graph の読み取り範囲の解決）を受けます。`startMcpHttpServer` は、リクエストごとに `createServer` か `serverOptions` を受け、認証済みの呼び出し元を `auth.principal` として渡します。型と既定値は `@unson/brainbase-mcp/server` の `BrainbaseHostInjection`・`BrainbaseServerAuth`・`BrainbaseOrganizationTools`・`BrainbaseGraphScopeResolver`・`LOCAL_GRAPH_SCOPE` として使えます。ステートレスの `statelessSessionId` は、MCP の `initialize` リクエストのときだけ呼ばれ、返した ID を `Mcp-Session-Id` として発行します。後続の POST は、クライアントがその ID を送り返してもステートレスに処理し、400「Server not initialized」にはしません。注入しなければ、これまでと同じローカル単一所有者の動きのままです。既存の export・エラーコードは変わりません。DB・認証・権限ポリシーの変更はありません。

## Candidate — v0.52.28（npm公開前）

0.52.22 の上に積む版です。0.52.23〜0.52.27 は別の候補（#1324・#1325・#1327・#1331・#1337）に予約されています。

MCP の共通ローダー（`createLocalMcpServer`）に、任意の `toolIntent` を足します（#1341 の main 移植）。設定したホストだけ、`tools/list` の全道具に任意の引数 `intent`（道具を呼んだ目的を1文で）を足し、handler の前に外して、鍵・メール・電話番号・12桁以上の数字・URL の query を伏せた文を `record` へ渡します。記録は待たず、失敗しても呼び出しの結果は変わりません。設定しないホストの `tools/list` と呼び出しは従来と同じです。使いにくさを報告する `send_feedback` の共通部品（`createMcpSendFeedbackRuntimeTool`、`SEND_FEEDBACK_TOOL`、入力の検査と整形）も足します。保存はホストが行い、書き込みを許す面にだけ出す想定です。既存のexport・エラーコードは変わりません。DB・認証・権限ポリシーの変更はありません。

## Candidate — v0.52.23（npm公開前）

0.52.22（#1299）の公開後に出す版です。議事録の一覧・詳細・作成画面で、参加者の ID（`per_xxx`）を人物名で表示します。人物名を確認できないときは「名前未確認」と ID を補助として表示します。人物名は画面ごとに 1 回の Graph 読み取りで一括取得し、参加者ごとの問い合わせを行いません。共通 UI の `createMeetingMinutesUI` はホストから `loadParticipantNames` と `participantDisplay` を受け取れます。DB・認証・権限ポリシーの変更はありません。

## Candidate — v0.52.22（npm公開前）

0.52.21（#1322）の公開後に出す版です。#1322 が先に公開される前提です。

議事録の画面で、会議作成フォームの本文欄の見出しと入力案内を、利用側が `createBodyLabel` と `createBodyPlaceholder` で渡せるようにします。未指定または空白だけなら従来の「本文（任意）」「会議の本文を入力」のままで、送信する項目（`initial_body`）は変わりません。表形式の議事録画面（`pagePresentation: 'table'`）では、利用側が `recommendGrouping: 'project'` を渡したときだけ、おすすめタブの会議をプロジェクトごとの見出し（件数バッジつき）で括り、プロジェクトの無い会議は「未分類」として末尾にまとめます。他のタブと、指定しない利用側の表示は変わりません。共通部品 `workspaceSettingsSection` に、件数をバッジで出す `countAppearance: 'badge'` を足しました（未指定は従来の「n件」）。DB・認証・権限ポリシーの変更はありません。

## Candidate — v0.52.21（npm公開前）

#1274 の世界モデル標準資源契約 `brainbase.world-model-resources.v1` を `@unson/brainbase-mcp/world-model-resources` から利用できるようになります。標準の変数・モデル・制約の定義、認知負荷と AI 作業の無駄の割合を評価する関数、業務資源の観測値を正規化する関数を提供します。欠測や期限切れの観測値は評価不能として扱います。

## Candidate — v0.52.20（npm公開前）

0.52.19（#1318）の上に積む版です。#1318 が先に合流する前提です。

判断履歴のツール（組織版の一覧・詳細）が、組織 API の応答に入っている入口 `antigravity`（Antigravity の IDE / CLI）を受け付けるようになります。これまで `JUDGMENT_HISTORY_ENTRYPOINTS` に `antigravity` が無く、組織 API が `coverage.sources` に必ず含める `antigravity` のせいで、一覧も詳細もすべて `judgment_history_invalid_response` になっていました。契約に無いほかの入口は従来どおり `judgment_history_invalid_response` で拒否します。既存のexport・エラーコードは変わりません。DB・認証・権限ポリシーの変更はありません。

## Candidate — v0.52.19（npm公開前）

ADR-003 D1 の残り 2 本（組織版の MCP 起動部と判断 Host）を公開版へ寄せるための 4 点を足します。`startMcpHttpServer` / `runServer` の HTTP 起動で、`protectedResource`（`createMcpProtectedResourceConfig`、または `MCP_HTTP_OAUTH_RESOURCE`・`MCP_HTTP_OAUTH_ISSUER` などの環境変数）を渡すと、OAuth の保護リソース情報（RFC 9728、`/.well-known/oauth-protected-resource`）を認証前に 200 で返し、未認証の 401 に `resource_metadata` 付きの `WWW-Authenticate` を付けます。設定がなければ従来どおり何も返さず、既定の値は持ちません。`startLocalKnowledgeDeliveryRecovery` は、Host の送信器へ任せる入力（`host`・`port`・`authMode`・`loadHost`）も受け、本人用ブリッジの判定（ポートなどの値は利用側が `ownerBridge` で渡す）に合うときだけ送信器を起動します。キューを自分で配る入力では `paths` を省いて `outboxDir` / `varDir` から送信ロックを導き、初回の配送失敗では起動を止めません。同梱の stdio MCP が `brainbase_resolve_turn` を一覧に出し、Host の解決接続（`judgmentResolution`）がなければ `judgment_resolution_unavailable` を返します。判断 CLI（`brainbase judgment:hook`）は、採用したターン入力を journal に `<turnRef>.turn-input.json` として保存し、Stop で消えていれば戻します。読み書きは `@unson/brainbase-mcp/judgment-turn-input` から使えます。既存のexport・エラーコードは変わりません。DB・認証・権限ポリシーの変更はありません。

## Released — v0.52.18（npm公開済み）

退役 API が、型ごとの項目をまだ埋めていない Foundation Draft（目的・世界モデルなど）も退役できるようになります。Graph の履歴トリガー（`contracts/foundation/graph-history.sql` の `foundation-graph-history.v1`）は、これまで型ごとの項目の省略を `adoptionState` が `draft` の行にしか許さず、退役の書き込み（保管先 `candidate`、`authorizedUses` を `["draft"]` に絞る）で共通項目だけの Draft を SQLSTATE 23514 で拒否していました（Host では 503）。退役した行も、保管先 `candidate` かつ `authorizedUses` が `["draft"]` のときに限り Draft と同じ扱いにします。提案中・承認済みの行、判断に使う許可を持つ行、オントロジー側に保管された退役行は従来どおり厳格で、書かれている項目の型検査も変わりません。既存のexport・エラーコードは変わりません。認証・権限ポリシーの変更はありません。

## Released — v0.52.17（npm公開済み）

判断の古い送信キューを、新しい送信キューへ記録を消さずに引き継げるようになります。`@unson/brainbase-mcp/judgment-event-outbox-compat` は、版名（`schema_version`）のない旧形式のキューファイルを読み、配送状態が正しいものだけを正規形式へ書き換えて、既存の `judgment-event-outbox` の配送規則に渡します。送信済みかどうかを確かめられない旧記録は、ネットワークに送らずバイト単位でそのまま dead-letter へ移します。`@unson/brainbase-mcp/judgment-host-compat` は、Host の `--read-audit` / `--read-repair` / `--deliver-knowledge-events` の呼び出し形を保つ互換ポートです。あわせて、同梱の stdio CLI が `brainbase_knowledge_event_record`・`brainbase_knowledge_retrieve`・`list_my_tasks` を公開し、接続がないときは `unavailable` を返します。`@unson/brainbase-mcp/local-mcp-runtime` から `runServer`・`toolsForMcpHttpAuth`・`startLocalKnowledgeDeliveryRecovery` を使えます。既存のexport・既定の動作・エラーコードは変わりません。DB・認証・権限ポリシーの変更はありません。

## Released — v0.52.16（npm公開済み）

判断フックで、Personal KG を `search_personal_kg` で読んだのに、読んだ記録が質問に答えているかの判定（`brainbase_personal_kg_answer_record`）を記録せずに終わるターンを、Stop で 1 回だけモデルへ差し戻して記録させます。Host は `block_kind: 'personal_kg_answer_record'` の block を返し、同じターンでは 2 回目を返しません。Claude Code のアダプターはこの block だけをモデルへの差し戻し（`decision: 'block'`）にし、ほかの block は従来どおり通知のままです。answer_record は知識イベントとは別に記録するので、監査行と `event_set_digest` は変わりません。Personal KG を読まないターンと、記録があるターンの Stop は変わりません。DB・認証・権限ポリシーの変更はありません。

## Released — v0.52.15（npm公開済み）

議事録の画面で、利用側が書き込み関数（`runMinutesWrite`）を渡したときだけ、会議の作成と新しい版の保存の間に「保存しています。」の仮表示を出し、保存先で確定した結果を読み直してから詳細を表示します。結果を確かめられないときは「保存結果を確認できませんでした。」と出し、利用側が確認の手段を渡していれば「保存結果を確認」で読み直せます。会議の作成は、利用側の作成範囲（`createWriteScope`）で前の作成結果が確かめられるまで次の作成を受け付けません。渡さない利用側の動作は変わりません。判断の履歴では、管理ターンの中で読んだ過去判断（`judgment_history_read` の事象で `status=found` の記録）を、判断記録の参照に `kind=judgment_history`・`usage=consulted` として載せ、画面の「判断の根拠」に「読んだ過去判断」として件数だけを出します。読んだことを「活かした」とは扱いません。DB・認証・権限ポリシーの変更はありません。

## Released — v0.52.13（npm公開済み）

組織版の人物・会社・案件を読むとき、組織版Webと同じ有効性にそろえます。開始前・終了済みの所属や、見えない会社は所属に含めず、会社一覧が上限の500件に達したときは所属を「確認できない」（`unavailable`）と返します。`search` は RACI の型を保存名（`raci_assignment`）で問い合わせ、依頼していない型が返ったときは `graph_retrieval_response_invalid` で止めます。`get_entity` と `resolve_entity` は、出典（`source_reference` / `source_status`）と所属の根拠（`member_of_evidence`）を返します。RACI割当は役割・担当者・権限範囲を、人物は現役で見える案件の役割（`project_memberships` / `raci_roles` / `project_membership_status`）を返します。案件一覧が上限に達したときや 403・404 のときは `unavailable` と空の根拠を返します。DB・認証・権限ポリシーの変更はありません。

## Released — v0.52.12（npm公開済み）

議事録の表形式の一覧で、まだ読み込んでいない古い会議があるあいだは、タブの件数を「50+」のように表示し、読み上げでも「50件以上」と伝えます。最初のページに確認待ちの会議がなくても、続きがあれば「確認待ち 0+」を選んだまま続きを読み込めます。すべて読み込むと、正確な件数に切り替わります。DB・認証・権限の変更はありません。

## Released — v0.52.11（npm公開済み）

目的と世界モデルを、記録を消さずに退役できるようになります。`@unson/brainbase-mcp/foundation-graph-write` の `validateFoundationGraphRetirement` は、版の食い違い・退役済み・別案件・権限根拠なしを止め、退役後の記録を下書き扱い（`authorizedUses: ['draft']`）に固定します。判断の目録は退役した記録を外し、`BRAINBASE_CATALOG_EXCLUDE_DRAFT=true` のときだけ下書きも外します（既定は外さない）。`createGraphFoundationReaders` には、認証済みの組織版読み取り専用の `trustedRlsVisibility`（既定 `false`）が加わります。共通の目的一覧・世界モデル画面は、利用側が退役の操作を渡したときだけ退役ボタンを表示します。DBの変更はありません。

## Released — v0.52.10（npm公開済み）

判断ハーネスの利用側が、SHA-256 で固定した `npm pack` の成果物から必要なモジュールだけを確認して読み込めるようになります（`@unson/brainbase-mcp/judgment-verified-module-loader`）。判断イベントの受け取り側は、状態ディレクトリを渡すだけで作れるようになり、呼び出し側が明示した `varDir` / `root` が環境変数より優先されます。既存の公開関数と既定の保存先は変わりません。

## Released — v0.52.9（npm公開済み）

テスト用の `@unson/brainbase-mcp/testing/digital-twin` が、WorkOS の認証（ログイン、トークン更新、Device Code）と、3つの組織×4つの役割の組み合わせを手元で再現できるようになります。本番の動作は変わりません。

## Released — v0.52.8（npm公開済み）

CLIは、コマンドを選んだ後に、その処理に必要なモジュールを読み込むようになります。

## Released — v0.52.7（npm公開済み）

MCP ホストが、認証済みの利用者に用途ごとのツール一覧を提示できる独立プロファイルを `@unson/brainbase-mcp/mcp-runtime` から登録できるようにします。

## Released — v0.52.6（npm公開済み）

Graph MCP の ID 指定による人物取得で、会社一覧が上限に達した場合も、取得済みの人物と記録上の所属を返します。

## Released — v0.52.5（npm公開済み）

Graph MCP のホスト向けに、ID 指定で取得した人物の会社所属を有効な `member_of` から解決し、肩書を明示する公開関数を追加します。

## Released — v0.52.4（npm公開済み）

## Released — v0.52.3（npm公開済み）

目的エディター、成果ナレッジ、プロジェクトワークスペースで共通の読み込み表示を取り込む URL に capability を付け、古いタブに残った互換性のないモジュールが再利用される問題を修正します。詳細は `docs/releases/0.52.3.md` を参照してください。

## Released — v0.52.2（npm公開済み）

判断履歴・成果ナレッジ・プロジェクトワークスペース・目的エディターで、読み込み中に共通のスケルトンを表示します。詳細は `docs/releases/0.52.2.md` を参照してください。

## Released — v0.52.1（npm公開済み）

Canonical Task をホストに組み込むための公開サブパスと SQL スキーマを追加します。詳細は `docs/releases/0.52.1.md` を参照してください。

## Released — v0.52.0（npm公開済み）

判断フレームに公開用の要約と理由を必須とし、組織の判断履歴を読むホスト向け MCP ツールと、ターン解決の読み取りドメインを追加しました。詳細は `docs/releases/0.52.0.md` を参照してください。

## Released — v0.51.16（npm公開済み）

`0.51.15` に RFC-004 の #1138・#1139・#1159・#1160 を取り込んだパッチです。判断ゲート v3.2 は明示的に選択した場合に有効になります。判断ノードの根拠評価にホスト向けのモード選択を追加し、リモート HTTP フックから v3.2 のテレメトリーを受け取れます。詳細は `docs/releases/0.51.16.md` を参照してください。

## Released — v0.51.15（npm公開済み）

`0.51.14`（`main` / `d545e9ce1`）に #1146（`c9f9d9b45`）・#1140（`76031e0ae`）・#1153（`f6af2dcf5`）と、`develop` `b57ef77eb` までの ADR-003 OSS 部品11件（#1147・#1152・#1142・#1143・#1144・#1151・#1141・#1148・#1149・#1157・#1145）を順に cherry-pick したパッチ候補です。会議の議事録 context の受領・MCP 部品、fetch を差し込む Honcho client、Canonical Task、MCP ツール、判断 MCP 契約、会議自動化、Graph MCP、知識イベントと学習の追加 subpath を公開します。RFC-004 の #1138・#1139 は 0.51.16 で扱い、ほかの未公開の `develop` コミットも含みません。詳細は `docs/releases/0.51.15.md` を参照してください。

## Candidate — v0.51.14（npm公開前）

`0.51.13` の `main` に #1150 の実行レシート送達スケジューラを移植したパッチ候補です。`@unson/brainbase-mcp/run-receipt-scheduler` はグループごとに最新の実行レシートを優先し、1回に送る件数と時間を制限します。通信に失敗した場合は再試行まで待ちます。キュー、排他制御、状態の保存、通信は利用側が用意します。詳細は `docs/releases/0.51.14.md` を参照してください。

## Candidate — v0.51.13（npm公開前）

`0.51.12`（`main` / `6e99b4eac`）に #1154（`cab43c808`）を取り込んだパッチ候補です。判断ランタイムで、対応する manifest を使うホストは過去の判断と本人の知識を参照する分類を選べます。詳細は `docs/releases/0.51.13.md` を参照してください。

## Candidate — v0.51.9（npm公開前）

`0.51.8`（`main` / `db93501fc`）に #1123（`821df897ced4`、Item #561 / #172）を単独で cherry-pick したパッチ候補です。Antigravity CLI 判断フックは、転送開始が失敗した場合に `last_start_error` に分類コードを記録し、後続ターンの開始が成功したらそのコードを消去します。npm 公開と利用ホストへの配備は別途確認します。詳細は `docs/releases/0.51.9.md` を参照してください。

## Candidate — v0.51.8（npm公開前）

`0.51.7`（`main` / `e15a6fd96`）に #1111（`9ef785cec`、Item #305 PR-1A）を cherry-pick したパッチ候補です。公開 subpath `@unson/brainbase-mcp/run-receipt` で、Orca の5分スナップショットと任意のコスト・鮮度・停滞情報を検証できます。npm 公開と利用ホストへの配備は別途確認します。詳細は `docs/releases/0.51.8.md` を参照してください。

## Candidate — v0.51.7（npm公開前）

`0.51.6`（`e249e7f92`）以降 `main` に既収録の `#1068`（`29973bff0`、`UNS-4244`：端末ログイン応答途切れ時の期限内再試行・Claude Code 判断フック再登録時の進行中ターン後続送信停止）を含む `main`（`29973bff0`）へ、`#1109`（`7d633cb45`、Item #172 / #330）のみを単独 cherry-pick したpatch更新候補です（他の未リリース `develop` コミットは含みません）。Antigravity CLI 判断フックの `stripOrcaInjectedPreambles` に線形時間の厳密な ISO-8601 暦・時刻・閏年・タイムゾーン検証と 0 件剥離 no-op 時の先頭・末尾空白無改変保持を導入し（Fix 2 / `UNS-7129` 修正）、あわせて `splitConcatenatedJsonTextBlocks` で Antigravity 連結テキスト末尾の既知 MCP トレーラー最大 2 行（`connection_scope`・`brainbase-knowledge-owner-audit`）を偽装拒否付きで決定的に分離・復元します（Bug B Trap 2）。破壊的変更はありません（詳細は `docs/releases/0.51.7.md` を参照）。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.51.6（npm公開前）

0.51.5（`main` / `efabe4cce`）に `#1107`（`e4fd852b0`、Item #266 / #267）のみを単独 cherry-pick したpatch更新候補です（他の未リリース `develop` コミットは含みません）。`src/judgment-task-progress.ts` から `zod` 依存を除去してゼロ外部依存の厳格バリデータへ置き換え、`dist/judgment-host.js` の外部依存ゼロ不変条件と `node_modules` 非存在の隔離 tarball 環境でのロード互換を回復しました。あわせて `tests/judgment-task-progress.test.ts` と `tests/judgment-host-zero-external-deps.test.ts` に Zod 4 `strict()` 互換および隔離ロード回帰テストを追加します。破壊的変更はありません（詳細は `docs/releases/0.51.6.md` を参照）。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.51.5（npm公開前）

0.51.4（`main` / `e743dbcbc`）に `#1105`（`8a6ae6b38`、URS-048 v4 案 C＋A / Item #220 `e4388`・Item #221）のみを単独 cherry-pick したpatch更新候補です（他の未リリース `develop` コミットは含みません）。`@unson/brainbase-mcp/knowledge-promotion` の `buildOrganizationKnowledgeEvent` で `personal_share` かつ `kind: 'decision'` の組織グラフ登録時の `decision_authority.decider_id` を申請者 `owner_person_id` から組織審査承認者 `approverPersonId` へ統一し、下流の `buildNormalizedGraphMutation` および `reconcileGraphProjection`（`decision_owner_person_id`）まで承認者へ整合させます。申請者・所有者の来歴（`owner_person_id`・`owner_consent_receipt_id`・`lineage`）および `withdrawPersonalShares` による本人撤回権限はそのまま維持します。破壊的変更はありません（詳細は `docs/releases/0.51.5.md` を参照）。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.51.4（npm公開前）

0.51.3（`main` / `862b25ea7`）に `#1094`（`5e902a369`、Item #184）・`#1095`（`ffa57f8c5`、Item #236）・`#1103`（`e67b2d2dc`、Item #172 / PR-A1）の 3 件のみを順番に cherry-pick したpatch更新候補です（他の未リリース `develop` コミットは含みません）。Antigravity CLI判断フックで `mcp__brainbase__*` ツール入力から Antigravity 合成 UI キー `toolSummary` をストリップし、MCP ツールスキーマの Gemini プロファイル（`BRAINBASE_MCP_SCHEMA_PROFILE=gemini`）で `nullable: true` なプロパティを `required` から除外して省略可能注記を付与します（`standard` プロファイルは無変更）。あわせて `judgment-node-evidence` で `previous_result_tool_use_id` の空文字・省略・`undefined` を `null` へ正規化し、世界モデル再検証キューの公開 subpath `world-model-revalidation-queue` と読み取り専用 CLI `brainbase world-model:revalidation-queue` を追加します。破壊的変更はありません（詳細は `docs/releases/0.51.4.md` を参照）。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.51.3（npm公開前）

0.51.2（`main` / `4a7abf68a`）に `#1092`（`c8374b248`、Item #165）のみを単独 cherry-pick したpatch更新候補です（他の `develop` コミットは含みません）。Antigravity CLI判断フックで `buildSystemMessageStep()` から `metadata.user_markdown` を削除して `hookcaller.go:56` の protojson panic を解消し、`systemMessage`（監査サマリ行）と `additionalContext` をモデル文脈へ統合します。あわせて `PostToolUse` 発火時に `transcript.jsonl` が未 flush でも `transcript_full.jsonl` および `steps/<stepIdx>/output.txt` から既存の安全境界（`openat2`・no-symlink・512 KiB 上限・`[stepIdx]` 厳密限定・非 `ENOENT` 即 `null`・`toolUseId` 整合）を通して fail-closed にツール結果を回収し、並列ツール実行時の隣接ステップ誤回収を防止します。破壊的変更はありません（詳細は `docs/releases/0.51.3.md` を参照）。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.51.2（npm公開前）

0.51.1（`main` / `1a653d52`）に `#1090`（`543991814`、Item #165）およびテスト専用の実行時間閾値安定化（`6580029ef`）のみを cherry-pick したpatch更新候補です（他の `develop` コミットは含みません）。Antigravity CLI判断フックで複数 JSON ブロックが連結された MCP ツール応答を O(n) で分割して `isTruncatedToolResult`・`extractToolResultTextBlocksFromTranscript`・`handlePostToolUse` で複数 text block として復元し、JSON 文字列値内の `<truncated N bytes>` による誤判定を防ぎます。あわせて 500k+ 文字線形時間テストの上限を 5,000ms に調整し、共有 CI ランナー負荷時のフレークを防止します。破壊的変更はありません（詳細は `docs/releases/0.51.2.md` を参照）。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.51.1（npm公開前）

0.51.0（`8b9acad36`）に `#1088`（`8796d79e7`、Item #165）のみを cherry-pick したpatch更新候補です（他の `develop` コミットは含みません）。Antigravity CLI判断フックで切り詰められたツール結果を `transcript_full.jsonl` および `.system_generated/steps/<n>/output.txt` から復元する処理を追加し、`systemMessage` のみ返却時の `buildSystemMessageStep` 空文字不具合を修正し、切り詰めマーカー・バナーURLパースの正規表現ReDoS要因を解消します。破壊的変更はありません（詳細は `docs/releases/0.51.1.md` を参照）。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.51.0（npm公開前）

0.50.31に `develop`（`8271da54`）を統合するminor更新候補です。`main` に先行出荷済みの `0.50.25`〜`0.50.31` の全機能・セキュリティ修正を保持しつつ、組織固有機能3件をOSSから削除します：予約（`./resource-reservations`・`./resource-reservation-http`、#1027、移設先 `brainbase-organization#1428`）、メンバー招待（`./organization-member-invite`・`./organization-member-invite-http`、#1037、移設先 `brainbase-organization#1473`）、実行の意図（`./execution-authority`・`./execution-authority-http`、#1040、移設先 `brainbase-organization#1476`）。併せて `judgment-event-outbox`（#1084、RFC-002 PR-3b）で `JudgmentOutboxPostAck['candidate_id']` / `JudgmentOutboxReadback['candidate_id']` を `string | null` へ拡張し、`episode` イベントに限り整合した `candidate_id: null` を受理します（非 `episode` は従来どおり非空文字列必須で fail-closed）。新規公開subpathとして世界モデルの逆引き影響インデックス `world-model-impact-index`（#1044）を追加し、Canonical Task の nullable `start_at`（#1010）、MCPツール定義のポータビリティ適用（#1046・#1063）、`judgment-host` の有効Git作業ツリー探索と再計画ゲート（#970・#973・#976）、状態遷移整合・UI通知改善（#960・#961・#996・#1015・#1034・#1035・#1036）を含みます。破壊的変更の移行手順は `docs/releases/0.51.0.md` を参照してください。npm公開と利用ホストへの配備は別途確認します。

## Released — v0.50.31

0.50.30に、持ち込んだ記録の一覧をホストが組み立てる場合に、共通の右詳細だけを開ける明示選択を追加したpatch更新です（#1081、#1082）。手順の帯と押して選ぶ候補を共通部品に加え、同じ取り込みのID・照合用コードを確認して詳細を表示します。古い応答や閲覧できなくなった記録が詳細に残ることを防ぎます。個人版の既定の一覧・詳細と取得・認可・保存の契約は維持し、持込記録に関する表示語をそろえます。npmには2026-11-25 08:20:16 JSTに公開しました。利用ホストへの配備は、この記録だけでは確認できません。

## Released — v0.50.30

0.50.29に、Antigravity CLIの判断フック対応（公開subpath `antigravity-judgment-hook`・CLI `judgment:antigravity-hook` / `judgment:install --target antigravity`・`'antigravity'` ホスト対応、#1077）と本人JWTのホスト側project解決（#1032）、`judgment-event-adapter` の `project_code` ハードコード解消と outbox の `projectCodes` スコーピング整合（RFC-002 PR-1、#1070）、および RFC-001 v2.0 の推論品質基盤（既定OFFのライブ推論ゲート v3.1・セッション内ミニ世界モデル v2 と非digestテレメトリ・公開subpath `judgment-reasoning-audit` とオフライン7項目二値監査 / PoLL 2-of-3 審査、#1045・#1047・#1061・#1062・#1069）を加えたpatch更新です（#1083）。TypeScriptの公開型で `JudgmentKnowledgeEvent['applicability_scope']['project_code']` を `'brainbase'` から `string` へ拡張し、`RemoteJudgmentHookHost`・`JudgmentExecutionHostType`・`JudgmentRuntimeRuntimeContext['host']`・`JudgmentRuntimeRuntimeContext['entrypoint']` に `'antigravity'` を追加するため、厳格な型検査を使う呼び出し側は移行が必要です（詳細は `docs/releases/0.50.30.md` を参照）。また、本人JWT認証の `claude-code` 呼び出しで `project` を省略した場合の挙動は、従来の `invalid_project_code` からHost側での自動解決（`resolveProjectCode` または本人の単一project）または新規エラー（`judgment_project_unresolved` / `judgment_project_lookup_failed`）へ変わります（#1032）。Antigravity CLI判断フックの `transcriptPath` 読み取り（`last_assistant_message` / 非システム `USER_INPUT` 補完）は、カーネル強制のルート境界・シンボリックリンク禁止保証のため Linux 5.6+（`openat2(RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS)`・対応アーキテクチャ `platform.machine()` 許可リスト: `x86_64` / `amd64` / `aarch64` / `arm64` / `i386` / `i686` / `armv7l` / `armv6l` / `riscv64` / `s390x` / `ppc64le` / `ppc64` / `loongarch64`・`/proc/self/fd`・固定パス `python3`）および OS `flock` 環境を対象とし、macOS / Windows や未対応アーキテクチャ等の非対応環境（または `openat2` が制限されたコンテナ環境）ではフォールバックせず安全側（fail-closed）で transcript 読み取りを拒否（空扱い）し、フック本体は fail-open 応答（`{}` / `{"decision":""}`）を維持します。それ以外の既存のランタイム既定動作・MCPツール・認証・権限の境界は維持します。npmには2026-11-25 07:25:23 JSTに公開しました。利用ホストへの配備は、この記録だけでは確認できません。

## Released — v0.50.29

0.50.28に、Gemini / OpenAI / Claude / Codex 間でMCPツールの `inputSchema` を正規化・検証する公開subpath `mcp-tool-schema-portability`（#1046、#1063）を最小差分で加えたpatch更新です（#1076）。既存の公開API、MCPツール、既定の振る舞い、認証・権限の契約は変更しません。npmには2026-11-25 03:48:12 JSTに公開しました。利用ホストへの配備は、この記録だけでは確認できません。

## Released — v0.50.28

議事録の共通UIが、対象の会議・文書ごとの編集可否と、編集できない理由をホストから受け取れるようにしたpatch更新です（#1073）。プロジェクトを1つ選ぶ必要がある場合と権限不足の案内を分けます。従来のbooleanを返す呼び出しとの互換性を保ち、認証・権限の判定は変更しません。npmには2026-11-24 23:45:53 JSTに公開しました。利用ホストへの配備は、この記録だけでは確認できません。

## Released — v0.50.27

プロジェクト詳細をホスト追加タブ・概要・記録探索・その場の設定編集で組み立てる共通UIを加えたpatch更新です（#1071、#1072）。ID未取得の資料と未確認・部分取得・失敗の区別を保ち、背景更新中のfocusや保存結果の確認を維持します。個人版の既定2タブと取得・認可経路は変えません。編集操作は「編集」「キャンセル」「変更履歴」にそろえます。判断そのものの訂正・取り消しは変更しません。npmには2026-11-24 16:23:45 JSTに公開しました。利用ホストへの配備は、この記録だけでは確認できません。

## Released — v0.50.26

0.50.25のClaude Codeの判断フックで、`brainbase_resolve_turn`が通ったターンの記録を、組織版の判断の履歴に出せるようにしたpatch更新です（#1065）。これまでは、ターンの記録に最初の受け取りを付けて送っていたため、履歴の読み口が受け取りの食い違いとして捨てていました。最後に成功したresolve_turnの契約を付けて送り、別の人・別のテナントの契約には付けません。既存の公開API、MCPツール、認証・権限の契約は変更しません。npmには2026-11-24 12:56:28 JSTに公開しました。利用ホストへの配備は、この記録だけでは確認できません。

## Released — v0.50.25

0.50.24に、本人が端末から `brainbase login` でログインし、tokenを手元に保存して自動で更新する公開subpath `brainbase-login`（#1041）と、Claude Codeの判断フックを公開パッケージに入れて `judgment:install --target claude-code` で登録する公開subpath `claude-code-judgment-hook`（#1042）を加えるpatch更新候補です。既存の公開API、MCPツール、認証・権限の契約は変更しません。npmには2026-11-24 02:40:55 JSTに公開しました。利用ホストへの配備は、この記録だけでは確認できません。

## Released — v0.50.24

0.50.20のあとに公開した0.50.21〜0.50.23の共通UIの追加に、判断の依頼のプロジェクトを決める順序を公開subpath `judgment-project-binding` として加えたpatch更新です（#1048）。Claude Codeのターンで明示したプロジェクトを、公開relayのrepoの紐づけより優先します。0.50.21では、共通ヘッダーにタブを渡したときもページ名を1行目に残します（#1026）。0.50.22と0.50.23では、行の小さな操作・選択の帯・状態の札・空の一覧の案内などを、明示して選ぶ共通部品として加えます（#1028、#1029）。既存の既定の見た目、公開API、MCPツール、認証・権限の契約は変更しません。npmには2026-11-23 08:44:58 JSTに公開しました。利用ホストへの配備は、この記録だけでは確認できません。

## Candidate — v0.50.20（npm公開前）

0.50.19に、判断の履歴の絞り込み（検索・期間・プロジェクト・判断したAI）を小窓から出して一覧の直上に常に並べ、件数行を仕事ページと同じ「取得済み・条件一致・表示・総数」の形にそろえる（#963）patch更新候補です。`memory:list` が失敗したときに正本のロックを残さないよう直します（#1024）。正本ロックを同じプロセス内では来た順に待ち、正本ファイルを同時に読むようにします（#1023、待ち時間の上限は既定5秒のまま）。公開API、MCPツール、認証・権限の契約は変更しません。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.50.19（npm公開前）

0.50.18に、hosted MCP で Claude Code の判断hookを受け取るHTTPの受け口（公開subpath `remote-judgment-hook-http`）と、受け付けたやりとりを組織APIへ送る `judgment-journal-turn-publisher` を加える（#990）patch更新候補です。認証はホストが先に確かめ、共有bearerや会社権限の認証では remote の Claude Code 宣言を受け付けません。既存の公開API、MCPツールの動きは変更しません。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.50.16（npm公開前）

議事録の横一覧・見方タブ・条件小窓・右詳細を明示選択できるpatch更新候補です。一覧へ現行版の最小確認状態を投影し、本文の新版保存と旧版保持、未保存保護、既存の操作を維持します。取得・認可経路や配色の値は変更しません。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.50.15（npm公開前）

0.50.14に、世界の配置moduleから外した2つの書き出し名（`districtStreetLots`・`districtGroundPlan`）を互換用に戻す（#1002）patch更新候補です。配備前に開いたタブが新しいファイルに古い名前を求めても読み込みが失敗しないようにします。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.50.14（npm公開前）

0.50.13に、世界タブの3つの縮尺（世界・事業・仕事の集まり）と、縮尺ごとの「いまの動き」、庁舎を中心に輪で広がる事業の区画を加える（#998）patch更新候補です。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.50.13（npm公開前）

0.50.12に、判断の枠組みの証拠判定を公開subpath `@unson/brainbase-mcp/judgment-frame-evidence` として加える（#995）patch更新候補です。同じ会話で読んだ一覧のdigestを渡すと、一覧を読み直していない依頼も完結と判定できます。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.50.12（npm公開前）

共通ヘッダーを52px・下線付きへそろえ、タブと右の道具を渡すslotを追加するpatch更新候補です。見方タブ、コンパクト検索・候補選択、条件チップ、丸い選択肢、2列の操作小窓、右から開く入力枠、色帯付きの札行と並び替えの動きを共通部品へ追加します。既存の公開APIと既定の見た目を保持し、新しい見た目は明示選択で使います。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.50.11（npm公開前）

0.50.10に、共通部品のdialogの背景クリックを`closedby="any"`でブラウザに任せる変更（#992）を加えるpatch更新候補です。未対応のブラウザでは、これまでの判定を代替として残します。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.50.10（npm公開前）

0.50.9にUNS-363 / #989のpersonal_knowledge_rejectを追加するpatch更新候補です。ローカルモードでは「local retraction is not supported」エラーで失敗し、ネットワークI/Oやファイルへの書き込みは行いません。npm公開と利用ホストへの配備は別途確認します。

## Candidate — v0.50.2（npm公開前）

`develop` cba9d949 までをまとめるpatch更新候補です。共通の議事録画面が全ページを辿るのをやめ、新しい順の最初の50件だけを表示して、続きは「もっと見る」で読みます（#946）。task-save の基準比較ツールを追加します（#945、package外）。npm公開と利用ホストへの反映は、この候補記録だけでは確認できません。

## Candidate — v0.50.1（npm公開前）

`develop` bb2a2fa4 までをまとめるpatch更新候補です。議事録一覧（`list_meetings` と `GET /api/meeting-minutes`）に件数の上限（既定100、最大500）と `next_cursor` によるページ分けを足し、共通の議事録画面が続きのページを辿って全件を表示します（#939）。引数なしの `list_meetings(context)` は今までどおり配列を返し、options を渡したときだけページで返します（#943）。judgment DAG を外部レビューagentに合わせ、契約のハッシュを更新します（#940, #944）。VibePro producer の公開契約テストをCIで実行します（#937）。npm公開と利用ホストへの反映は、この候補記録だけでは確認できません。

## Candidate — v0.50.0（npm公開前）

`develop` 8d1449bc までをまとめるminor更新候補です。所有権サーベイの検証のOSS化（#936）、agent限定のTask queueの道具と共通契約テスト（#930）、OSS公開契約のfixture（#931〜#933）、議事録名とbuildの修正（#926・#927）を含みます。npm公開と利用ホストへの反映は、この候補記録だけでは確認できません。

## Candidate — v0.49.1（npm公開前）

共通ナビゲーションの見出しリンクにホスト指定の装飾アイコンとクラスを渡し、グループの余白や見出しの文字組をCSS変数で調整できる候補です。指定しないホストの表示と既存のナビゲーション操作は変更しません。npm公開と利用ホストへの反映は、この候補記録だけでは確認できません。

## Candidate — v0.49.0（npm公開前）

RQ-113のソースに依存しないentity index builderを、新しい公開subpath `@unson/brainbase-mcp/entity-indexer` に追加するminor更新候補です（#920）。`buildIndex`・`createEmptyIndex` と関連するhelper・型を提供し、既存の `createEntityIndexCache` のbuildとして利用できます。`GraphAPISource`・認証・evidence関数はホスト側に残します。npm公開・利用ホストの取り込みは、この候補記録だけでは確認できません。

## Released — v0.48.4

共通UIのトークン（`ui/brainbase-tokens.css`）に共有モーショントークンを追加し、drawer退場を150ms、toast消去を200msへ短縮します。`ui/workspace-kit.css` はfallback付きの `var()` でトークンを参照します。入場・検索帯・モバイル・reduced motionの挙動は維持します（#909）。

- 受信箱・情報の「種類」・プロジェクトの記録のタブを矢印キーで切り替え、選択の下線をすべらせます（#903）。
- 共通の主ボタンを目立たせ、パンくずと受信箱の期限切れの文字を読みやすくし、受信箱の取得失敗の理由を開いて見せます（#904）。
- Workerの判断をローカルoutboxへ書く共通の送り口の契約と骨格を追加します。既定では外部へ送信しません（#907）。
- 既存UI部品の再利用を推奨しつつ、資料の取得や部品利用・登録・デザイン確定を開発の前提にしない方針を明記します（#908）。
- 正式リリース検証のVitest並列数を4から2へ下げます（#912）。
- 判断ライフサイクルのHost builderとの一致を確かめるテストを、実行環境に左右されないようにします（#914）。

npm公開済みです。npmの`latest`は`0.48.4`を指し、registryの`gitHead`は`28e45e4b`です。利用ホストへの取り込みと本番反映は別途確認します。

## Candidate — v0.48.3（npm公開前）

共通UIのトークン（`ui/brainbase-tokens.css`）に `--bb-color-muted-on-surface` を追加します。色付きの背景では `--bb-color-muted` をこのトークンへ切り替え、小さな補助テキストを読みやすくします（#911）。npm公開・利用ホストの取り込みは、この候補記録だけでは確認できません。

## Candidate — v0.48.2（npm公開前）

共通UIのトークン（`ui/brainbase-tokens.css`）を紺・ミントのテーマとNoto Sans JPへ切り替えます。フォントは `--bb-font-sans`・`--bb-font-weight-medium`・`--bb-font-weight-body` で指定します。状態色の意味を保ち、ホストは引き続きトークンを上書きできます（#910）。npm公開・利用ホストの取り込みは、この候補記録だけでは確認できません。

## Candidate — v0.48.1（npm公開前）

0.47.5以前の共通部品を読み込んだままの古いタブで、判断の履歴と目的と現状の画面が開かなかった不具合を直します。両画面は共通部品を別名（`workspace-kit.js?capability=loading-stage-v1`）で読み込みます。npm公開・利用ホストの取り込みは、この候補記録だけでは確認できません。

## Candidate — v0.48.0（npm公開前）

`develop` をまとめて公開する候補です。0.47.3〜0.47.6 で `main` にだけ出した変更も含みます。

- 受信箱: 今日決めることの表示と元に戻す（#881）、取得元が使えないときの空表示の誤りの修正（#894）、行の操作の手触り（送信中の停止・成功の表示・読み上げ・`facts`・行内の確認・期限の表示、#898）。
- 共通UI: 待ち時間の表示（#866）、薄いヘッダーと右詳細パネル（#874）、タブの見た目（#883）、議事録の検索帯（#886・#888）。
- Canonical Task: `record_kind` と台帳列（#870）。利用側は `docs/releases/unreleased-record-kind.md` の順で、追加の列を先に適用してから取り込みます。
- リリースノートの下書きの抽出と `docs:check` の延長（#896）、埋め込みの上流エラー本文の記録（#869）。
- 依存: zod 4（#868）、npm audit の修正（#867・#899）。
- これらは公開候補の記録であり、npm公開、registry readback、利用側の取り込みは未確認です。

## Candidate — v0.47.2（npm公開前）

共通操作帯と議事録のcompact表示を明示オプションで追加します。既存の検索・権限・保存・取得失敗・空状態の契約を維持し、別ホストのexpanded表示を変更しません。npm公開・利用ホストへの取り込み・本番反映は、この候補記録だけでは確認できません。

## Candidate — v0.47.1（npm公開前）

共通UIのタイトルだけの44px固定ヘッダーと必要時だけ開く右詳細drawerを公開候補に追加します。知識・議事録のdrawer表示は明示オプションで、既存のinline表示やデータ契約は維持します。npm公開・利用ホストへの取り込み・本番反映の完了は、この候補記録だけでは確認できません。

## Candidate — v0.47.0（npm公開前）

- `canonical_tasks` に bot task queue 用の nullable 列 `claimed_by`・`claimed_until`・`status_detail` を追加しました（`ADD COLUMN IF NOT EXISTS`）。`status_detail` の CHECK（started / waiting_for_review / blocked / NULL）、claim の組の CHECK、部分索引 `canonical_tasks_claimed_by_until_idx` を含みます。状態の5値 CHECK と GRANT は変えていません（#861）。
- 公開CIの正式リリース検証ジョブ `formal-release-validate-linux` を self-hosted runner で実行するようにしました。npm publish ジョブは `ubuntu-latest` のままです（#860）。
- これらは公開候補の記録であり、consumer検証、npm公開、registry readback、本番反映は未確認です。

## Candidate — v0.46.1（npm公開前）

- Plaud MCP 0.3.12+ が list / transcript 応答を `untrusted-user-data` ブロックで包む形式に対応しました。`payloadOf` で展開し、list の未知形状は空同期にせず失敗します。`listRevision` が 2 未満のときは 30 日分の再一覧を一度だけ行います（#856）。
- `@modelcontextprotocol/sdk` と `hono` を npm audit 対応の版へ更新しました（#857）。
- これらは公開候補の記録であり、consumer検証、npm公開、registry readback、本番反映は未確認です。

## Candidate — v0.46.0（npm公開前）

- Canonical Taskの作成と監査を同一DBトランザクションで確定できるよう、`CanonicalTaskRepository.createWithAudit`（任意）と、`CanonicalTaskAuditRepository.supportsTransactionClient` / `upsertAuditLog(entry, { client })` を追加しました。両方の能力が揃う場合だけ同一トランザクションを使い、監査writerが失敗した場合はTaskのINSERTをrollbackして `task_audit_unavailable` を返します。既存の構成の挙動は変わりません。
- PostgreSQL storeに `createWithAudit` を追加し、BEGIN → Task INSERT → 監査 → COMMIT を同一clientで実行します。失敗時はROLLBACKします。`CANONICAL_TASK_PG_TEST_URL` を指定した統合テストでcommitとrollbackを検証できます。
- これらは公開候補の記録であり、consumer検証、npm公開、registry readback、本番反映は未確認です。

## Candidate — v0.45.0（npm公開前）

- 今回追加する公開subpathは `./run-receipt-port`、`./meeting-source-mcp-adapters`、`./meeting-source-sync-common-adapter` の3つです。
- `./run-receipt-port` は `RunReceiptPort` と `assertRunReceiptPort` を提供し、実行記録の保存・照会をホストのportへ差し込めます。`./meeting-source-mcp-adapters` は Tactiq と Plaud のMCP応答を共通の会議ソースへ整形します。`./meeting-source-sync-common-adapter` は会議ソース同期の共通adapter契約を提供します。接続、OAuth、資格情報、保存は利用側のホストが担当します。
- 既存の `./mesh` を拡張し、`parseMeshEnvelope` を追加しました。既存の封筒・ノード・問い合わせの検査と整形、送信受付の `answer_status: "unknown"` の生成に加え、JSON文字列または値を同じ厳格な境界で検査できます。ネットワーク、認証、暗号、永続化は含みません。
- 既存の `./routines` を拡張し、3つのAPI（`assertRoutineProductionPorts`、`createRoutineProductionPorts`、`extractRoutinePersonalKgCandidates`）と、`RoutineProductionPorts` の11個のホストport（`reconcile`、`compress`、`buildNightOutput`、`verify`、`recallGraph`、`recallPersonalKg`、`generate`、`recordUsage`、`evaluateMetrics`、`createImprovementCandidates`、`listKnowledgeReviews`）を提供します。前者2つはportの組み立て時検査、後者は会議ごとのPersonal KG候補を `adopted`・`rejected`・`needs_review` に集計します。認証、DB、Personal KGへの昇格、保存、外部送信は利用側のホストが担当します。
- npm公開、registry readback、consumer確認、本番反映は、候補docsの記載だけでは未確認です。

## Candidate — v0.44.2（npm公開前）

- 世界の通常説明箱を見方と凡例へ移し、都市を選べないときの案内は残します。
- 空は1つのアイコンボタンで自動・昼・夕方・夜を巡回します。
- 通知の枠を共通 `workspaceNotificationCard` に統一し、注意はアンバー、重大なエラーは赤で示します。既存の通知・ロード表示も同じ枠を使います。
- npm公開・組織版の正式依存更新・本番反映は、それぞれ確認が必要です。

## Released — v0.19.0

目的・保存時点の現状・哲学・世界モデルを同じ範囲で読む共通UIと読み取りAPIを公開しました。共通UIはホストから読取portを受け取り、組織の認証と許可範囲は組織版が担当します。組織版への取込みと本番画面の確認は別の段階です。

公開確認済みの配布証跡は次のとおりです。

- npm package [`@unson/brainbase-mcp@0.19.0`](https://www.npmjs.com/package/@unson/brainbase-mcp/v/0.19.0)
- npmの`latest`は`0.19.0`を指し、registryの`gitHead`は`7cd7be975882fd1cbc797b7992b27a221f9fc02f`、integrityは`sha512-2xFtzRvppxqVFzVhdySNoGqelZsJItQIvxljM7IBWE2pgFVIE1etY0K8Vh4GwFz3W+tD/hNDxaANxBZ2jVDyYA==`
- GitHub Release [`v0.19.0`](https://github.com/Unson-LLC/brainbase/releases/tag/v0.19.0)は同じcommitを指し、正式版としてLatestに掲載
- 公開とlatestの照合を完了したworkflowの検証済みrun [`37415232781` attempt 2](https://github.com/Unson-LLC/brainbase/actions/runs/37415232781/attempts/2)
- 空の設定・キャッシュを使う独立したnpm consumerで、正確なversion・integrity、新しい公開口、CLIの起動とPersonal Onboardingを確認

公開用の一時タグ`release-7cd7be975882`の削除は、registry権限エラーで未完了です。正式版の配布、`latest`、GitHub Releaseの照合は完了しています。

## Released — v0.18.1

0.18.1で、OSSのプロジェクトワークスペースの余白、文字の強弱、境界線を整理し、組織版のシンプルなデザインに合わせました。package stylesheetの公開口は既存のままです。

公開確認済みの配布証跡は次のとおりです。

- npm package [`@unson/brainbase-mcp@0.18.1`](https://www.npmjs.com/package/@unson/brainbase-mcp/v/0.18.1)
- 公開時点のnpmの`latest`は`0.18.1`を指し、registryの`gitHead`は`9037a15719140c0e5c4e28f29975f98aa970c557`、integrityは`sha512-K0KYduvNDb/RIDiwocm1PI0Wk8C095KZdv+FBlsbyYZPRRiw0XgYMTXwfe4yrJzsXghL4u4dfiDBAPmv6pO4oA==`
- GitHub Release [`v0.18.1`](https://github.com/Unson-LLC/brainbase/releases/tag/v0.18.1)
- 公開とlatestの照合を完了したworkflowの検証済みrun [`37413609018`](https://github.com/Unson-LLC/brainbase/actions/runs/37413609018)

## Released — v0.18.0

0.18.0までのnpm packageとGitHub Releaseで公開済みのOSS範囲です。

公開確認済みの配布証跡は次のとおりです。

- npm package [`@unson/brainbase-mcp@0.18.0`](https://www.npmjs.com/package/@unson/brainbase-mcp/v/0.18.0)
- 公開時点のnpmの`latest`は`0.18.0`を指し、registryの`gitHead`は`0913d58555fe29ce69b49bb85bf6e21b6c9ed6d9`、integrityは`sha512-/EKrE3r61tJgo5s85GMYEDzqh7HVjwgZo9T8DtbuM0vLRK2V7kBcfs7sj1CgFmCT0DqHi02vR3ZsTpJgSZmIuA==`
- GitHub Release [`v0.18.0`](https://github.com/Unson-LLC/brainbase/releases/tag/v0.18.0)
- 公開workflowの検証済みrun [`37409099606` attempt 2](https://github.com/Unson-LLC/brainbase/actions/runs/37409099606/attempts/2)

- ローカル優先のPersonal Onboarding Kit
- MCPによる`get_context`、`search`、`resolve_entity`などの文脈参照
- Graph v2とRelation Registry
- Ontology 2.0.0と履歴versionの解釈
- Graphの候補発見・関係探索・根拠取得と、任意の埋め込み接続
- OSS Graphを設定した組織サービスへ移行・検索するための明示的な接続境界
- Evidence Receipt
- Judgment systemとしてのCore Philosophy
- Judgment DAGのarchitectureとroadmap
- typed DAG contractとpreflight validation
- ローカルの決定論的Judgment DAG runner
- content-addressedなrun artifactの保存・検証付き再読込
- 過去runのreplay、outcome attachment、version間evaluationのprimitive
- 判断が生んだ変化を機械可読に表すvalue-proof contractとrenderer
- npm consumer smokeと公開契約digest
- OSSとOrganizationで共用するoutcome knowledge UI（Mana委任UIとicon assetsは0.9.0で共通UIから外し、組織版の画面にした）
- Organization版が共通UIを再実装せず、OSS packageから利用するための公開subpath

- Company OSのObjective、Variable、Model、Constraintを扱うversioned ontology foundation
- 判断問題のsnapshot、下位DAG composition、problem candidateの選択、evaluation、learning adoption
- resource reservation、execution authority、durable wait、historical judgment viewと既存記録adapter
- Company OSの目的・世界モデル・判断・評価を一周する匿名ホテルfixture

- `brainbase web:serve`で、今日、目的と現状、プロジェクトと関係者、情報と関係を1つのローカルWebホストに載せる
- 手元のGraphを理由と履歴つきで訂正する処理と、変更されないGraphの版の読み取り
- 判断価値記録の一覧、本人の評価と直すこと、引き継いだ経験・根拠の層、判断の種類ごとの委任の地図
- 根拠を保ったまま知識の検索を続ける処理（knowledge continuation / knowledge lookup）
- Foundation草案をGraphへ渡す共通の書込契約と履歴SQL
- 組織版と共用するUI部品、見た目の定義、別のホストが操作だけを足せる拡張点
- 組織へ送ったGraphの束の一覧（`brainbase graph:bundles`）と、手元の記憶を選んで登録し直す操作（`brainbase memory:list`、`brainbase memory:register`）
- Graphの束の検証・検索に使う関係IDと埋め込みの生成の公開subpath（`canonical-graph`、`embedding-provider`、`graph-embedding-provider`）
- 知識を探す正本を内容の種類と相手から決める部品の公開subpath（`knowledge-resolution-service`）
- チームの文書を所有repoへ書き込むときの検査と読み戻しの照合、知識の取り込みと下書きの回答の検証、会議ソース（Tactiq・Plaud.ai）のカタログの公開subpath（`canonical-document-writer`、`knowledge-capture-preview`、`meeting-source-integration-catalog`）
- 判断の解決で判断Hookと解決の経路・サービスが共有するエラーの型・正規JSON・要求digestの公開subpath（`judgment-resolution-contract`）
- Graphの変更計画の組み立て・適用・スナップショットの検査とハッシュ、記憶の記録を見てよい範囲の判定の公開subpath（`graph-maintenance-engine`、`memory-scope-policy`）
- Graphのオントロジー（型と関係の定義の検査、決定の推論、版の候補の組み立て、署名つき公開の受領証の検証、版の登録簿）の公開subpath（`ontology-kernel`、`ontology-registry`、`ontology-publication`、`ontology-release-trust`）

- Mana委任UI（`ui/outcome-mana`、`ui/icons/mana`）と公開subpath（`./ui/outcome-mana`、`./ui/outcome-mana.css`、`./ui/icons/*`）を共通UIから外した。Unsonの実行基盤（Mana）に結びつくため、組織版の画面として組織版が持つ。0.8.0の公開subpathのうちこの3件を削除する互換を壊す変更なので、0.8.0からのminorにした。そのほかの0.8.0公開subpathは削除・変更していない

- プロジェクトの目的・対象・用語・関係者・タスク・判断・根拠をまとめる共通UI
- Sigma.jsによる2Dグラフと、記録の詳細・関係・出典をたどる表示
- 欠落・取得失敗・確認済みの空を区別する表示契約
- 保存された判断を、使われた参照・行った判断・実行・結果の履歴として読み返せる判断履歴UI。期間と検索で絞り込み、取得できた範囲と未接続・取得失敗・確認済みの空を区別して表示する

ここで示す公開確認はnpm packageとGitHub Releaseの配布状態を対象にします。公開manualのCloudflare Pages配信、Organization / Manaの本番接続、実案件での継続利用は、それぞれ別の確認対象です。

## Candidate — v0.44.1（npm公開前）

統合Canonical Taskの読み取り・保存処理と、段3の共通コアを追加します。共通コアは、ホストが渡す認証・テナント・保存portの境界を通して利用します。npm公開・本番配備・組織版ホストでの接続は未確認です。

## Candidate — v0.44.0（npm公開前）

議事録の詳細に「参加者」の行を足します。結べた人は名前で「人と会社」へのリンクにし、Google Meet の表示名などで人物が分からない参加者は「表示名（未確認）」の札にします。札を押すと、その場で候補を根拠つきで出し、1件ずつ人物・会社に結ぶか、人ではないと記録できます。結び付きの記録・権限・候補はホストが持ち、ホストが渡さなければ何も出しません。記録の型と認証・権限の契約は変更しません。組織版の画面への取り込みは別途行います。

## Candidate — v0.43.0（npm公開前）

左メニューを、押すとその画面が開く行き先そのものの並びに戻し、小見出し（会議・プロジェクト・調べる）で分けます。領域の中のタブは、画面が2つ以上ある行き先（設定）だけに出します。あわせて、受信箱の共通部品を足します。自分が対応しないと止まるものを「対応待ち」と「お知らせ」の2つのタブに集め、行ごとに「あとで」と「片付けた」を置きます。記録の型と認証・権限の契約は変更しません。組織版の画面への取り込みと、集約API（`/api/inbox`）は別途行います。

## Candidate — v0.42.0（npm公開前）

情報と関係に、本人だけが見られる画面「あなたの記憶」を足します。Brainbaseが自分について覚えていること（個人KG）を一覧で確かめ、1件を開くと、本文・状態・出どころ・AIが使う範囲・その記憶を使った判断を出します。判断の履歴の「本人の考え」からも、本人にだけ記憶を開けます。初版は読むだけで、訂正・取り消し・書き出しはできません。記録の型と認証・権限の契約は変更しません。組織版の画面への取り込みは別途行います。

## Candidate — v0.41.13（npm公開前）

左のメニューを6つの領域だけにし、領域の中の画面は本文の上のタブで切り替えます。領域を開くと、前回開いていた画面を開きます。世界の札に意味を添え、押すと理由と次にすることを出します。目的の行では、できることと、誰の何を待っているかを出します。記録の型と認証・権限の契約は変更しません。この版の npm 公開と、組織版の画面での確認は別途行います。

## Candidate — v0.41.12（npm公開前）

情報と関係を、一覧をその場で絞り込み、押した記録を1画面で開く「調べる」画面にします。引き継いだ自分の分と、情報の種類とつながり方の定義は別の画面へ移します。人と会社は、選んだ人・会社を詳細のページで開き、できる操作と、できないときの理由を見出しの下に出します。知識の組織全体の一覧は、Graphの状態を日本語で出します。記録の型と認証・権限の契約は変更しません。この版の npm 公開と、組織版の画面での確認は別途行います。

## Candidate — v0.41.11（npm公開前）

議事録の一覧で、キーワード・期間などで絞り込み、並べ替えられるようにします。会議を作れないときは理由を一言で出します。判断の履歴は、初めて見た人にも分かる言葉にし、1件を開くと、どの哲学・目的・世界モデルをどう使ったかと、本人の考え（個人KG）が入ったかが分かるようにします。記録の型と認証・権限の契約は変更しません。この版の npm 公開と、組織版の画面での確認は別途行います。

## Candidate — v0.41.10（npm公開前）

タスクの確認待ちに、待っている相手を人（Graphの人ID）としても持てるようにします。待っている相手・条件の自由記述は引き続き必須で、人は任意です。確認待ちへ移るたびに置き換え、確認待ちから出ると両方を消します。人を指定しない作成では欄を書かないので、列の無い保存先でも今のまま動きます。あわせて、議事録から、その会議で生まれたもの・残した場所・知らせた先へ移れるようにします。議事録の画面では、本文を直して新しい版として保存でき、作った本人は議事録を取り下げられます（npm の 0.41.10 は #809 のマージから公開されたため、この変更も含みます）。認証・権限の契約は変更しません。この版の npm 公開、保存先への列追加、組織版の画面での確認は別途行います。

## Candidate — v0.41.9（npm公開前）

共通部品に、中で検索できるプルダウンを足します。候補を名前と補足で絞り込み、キーボードと読み上げに対応し、候補が多いときは先頭だけを出して残りの件数を伝えます。あわせて、目的と現状で判断の哲学を「無い」と見せず、取り下げた記録で一覧を壊さないようにし、世界で押せそうな所は行き先へ進むか、押せない理由を見せます。認証・権限・正本データの契約は変更しません。この版の npm 公開、組織版への取り込み、本番画面の確認は別途行います。

## Candidate — v0.41.8（npm公開前）

知識の共通部品に、プロジェクトを選ばずに開ける一覧を足します。見られる範囲のすべてのプロジェクトと組織共通の知識・判断を、所属プロジェクト付きで並べます。他の画面で選んだプロジェクトに黙って絞りません。全体の一覧は閲覧だけで、登録や改訂はプロジェクトを選んでから行います。見出しが無い記録は、要旨か本文の最初の行を見出しにします。件数の上限に達したときと、記録が無い・条件に合わない・読めなかったときを分けて出します。認証・権限・正本データの契約は変更しません。この版の npm 公開、組織版への取り込み、本番画面の確認は別途行います。

## Candidate — v0.41.7（npm公開前）

議事録の一覧は、会議の日時が新しい順です。今日のまとまりは Asia/Tokyo の暦日です。会議の日時が無いときは、予定の開始・版の作成・取り込みなど、実際に使っている日付の意味で表示します。日時がまったく無い会議は、末尾の「会議の日時が未登録」にまとめます。

版の画面は読み取り専用です。会議を選んでいない詳細には案内を出します。確認されていない最新版は「確認待ち」と出します。古い版を開くと、最新版への案内を1回出します。編集できない旨の案内は灰色で1回です。本文の Markdown は見出しと箇条書きとして表示します。版の履歴は各版が2行で、作った人と確認した人を主体の ID で出します。表示名の別フィールドはありません。

予定と議事録の相互リンクは、予定 id の有無を確認するまで出しません。認証・権限・正本データの契約は変更しません。npm 公開後の版の読み戻しは、registry のキャッシュと反映の遅れがあっても収束するまで待ちます。この版の npm 公開、組織版への取り込み、本番画面の確認は別途行います。

## Candidate — v0.41.6（npm公開前）

判断の履歴の詳細を右パネルで表示し、詳細検索をボタン下の共通パネルへまとめます。右パネルは閉じると右へ薄く消え、呼び出した行へフォーカスを戻します。読み込み中は右上の共通通知へまとめ、完了後は通知を消します。取得失敗の理由・再試行と、未取得と登録なしの区別は維持します。

この版のnpm公開、組織版への取り込み、本番画面の確認は別途行います。

## Candidate — v0.41.5（npm公開前）

共通部品「人と会社」の一覧の見た目を整えます。人と会社に頭文字の印を付け、会社の種類（顧客・協業先・提案中）を色分けしたバッジで出します。種類の記録が無い会社にはバッジを出しません。社内・社外・会社ごと・所属未確認の見出しに人数を出し、上部に人と会社の件数と、その段へ移るボタンを置きます。一覧の行から内部IDを外し、右の欄には今までどおり出します。

段の構成、並び順、書き込みの操作、認証・権限と正本データの契約は変更しません。この版のnpm公開、組織版への取り込み、本番画面の確認は別途行います。

## Candidate — v0.41.4（npm公開前）

判断履歴の読み込みを速くします。journal の再読結果を保持し、読み取りを並列にして新しい記録から順に返します。複数の判断をまとめて照合する `findByResolutionIds` と `GET /api/judgment-history/resolutions` を追加し、範囲外と未存在はどちらも空として返します。判断履歴の画面は、一部だけ表示中と読み込み中の状態が分かる見た目に作り直します。

認証・権限と正本データの契約は変更しません。この版のnpm公開、組織版への取り込み、本番画面の確認は別途行います。

## Candidate — v0.41.3（npm公開前）

目的の一覧に保存時点の現状・確認待ち・確認日を並べ、行を選ぶと達成条件・確認の根拠・出典を共通モーダルで確認できます。哲学は初期展開、世界モデルは折りたたみ、説明は小さい共通ヘルプにまとめます。取得失敗・一部取得を通知へ渡す拡張と、スクロール後にふわっと消える共通の標準スクロールバーを追加します。

認証・権限と正本データの契約は変更しません。この版のnpm公開、組織版への取り込み、本番画面の確認は別途行います。

## Candidate — v0.41.2（npm公開前）

知識の「この判断を改訂」の入力欄を、表示幅に合わせて広げます。改訂の詳細を開いたときも本文欄がボタン列の固有幅に縮まず、狭い画面では画面幅に合わせて折り返します。これは入力内容と保存契約を変えず、共通UIの表示だけを調整するものです。

## Candidate — v0.41.1（npm公開前）

議事録の一覧と詳細に、ホストが解決した所属プロジェクトのラベルを表示します。会議の作成と議事録の編集は、ホストが渡す現在の許可状態に合わせて画面へ反映し、操作の直前にも再確認します。一覧や詳細の読み込みが逆順で完了しても古い応答を適用せず、絞り込みで対象外になった会議の詳細も再表示しません。認証・認可と所属の解決はホストが担当し、共有UIは渡されたラベルと操作可否を表示・制御します。

この版はnpm公開前の候補です。実際の公開状態と本番画面の確認は別途行います。

## Candidate — v0.41.0（npm公開前）

知識の保存競合時に入力・出典・提案を保持し、同じ下書きの最新版を確認してから、利用者が保持した内容を再適用して保存できます。目的の正本の確認結果、プロジェクトの関係者の取得状態、共通画面の取得失敗と再試行の案内を改善します。

## Candidate — v0.40.0（npm公開前）

「人を加える」で、その人が関わるプロジェクトを選べるようにします。人をプロジェクトに置くホスト（組織版）が選べるプロジェクトを渡したときだけ、選択欄を出して選ばないと保存しません。手元のPersonal Webは今までどおりです。

## Candidate — v0.39.0（npm公開前）

「人と会社」から、人と会社を作り、会社への所属を付け・終えられるようにします。終えた所属は消さずに終了日で残し、保存した後は正本から読み直して確かめます。会社は、属性とプロジェクトとの関係の役割から顧客・協業先・提案中を出し、関わるプロジェクトを「この会社のもの」と「顧客・協業先として関わるもの」に分けて出します。所属が分からない人には、人物の記録に文字で残っている会社名を「記録上のメモ」として出します（所属にはしません）。

## Candidate — v0.38.0（npm公開前）

Personal Web に「人と会社」を足します。Graphに登録された人を、所属する会社と自社から「社内」「社外（会社ごと）」「所属未確認」に分けて読み取り専用で並べます。自社が決まらないときは推測で分けず、「自社が未設定」と出します。メニューは組織版と同じ6つの領域の見出しで束ねます。

## Candidate — v0.37.0（npm公開前）

Taskの更新に `source_refs_append` を足します。今ある参照を上書きせずに新しい参照を追加でき、同じ参照は重複させません。同じ操作を再送しても版は増えません。

## Candidate — v0.36.0（npm公開前）

議事録の文書を取り下げる `withdraw_minutes` を足します。版と本文は消さず、取り下げた人と時刻を記録します。取り下げた文書は一覧の要約から外れ、詳細では履歴として読めます。

## Candidate — v0.35.0（npm公開前）

世界の部品に `waitingQueues` を足し、判断のほかの待ち行列（会議の振り分けなど）の件数と降り口を「待っている」に出せるようにします（前提台帳P17・D9）。件数が0の行列は出さず、読めない行列は0件と出しません。

## Candidate — v0.34.0（npm公開前）

Graphのオントロジー（型と関係の定義の検査、決定の推論、版の候補の組み立て、署名つき公開の受領証の検証、版の登録簿）を公開subpath `ontology-kernel`・`ontology-registry`・`ontology-publication`・`ontology-release-trust` として出します。brainbase-unsonの実装と同じ振る舞いで、版の登録簿は渡された設定フォルダから読みます。

## Candidate — v0.33.0（npm公開前）

世界に「あなたを待っている」判断の短い一覧が出ます（前提台帳U2）。新しい順に最大3件、本来の質問と「判断の履歴」への降り口を出し、超えた分は「ほかN件」と数えます。待っている判断が無ければ一覧を出さず、判断の記録を読めないときは0件とも出しません。あわせて、Graphの保守エンジンと記憶の範囲の判定を公開subpath `graph-maintenance-engine`・`memory-scope-policy` として出します。

## Candidate — v0.32.0（npm公開前）

世界の部品が、夜の記憶の整理の状態と、本人が決める記憶の候補の件数を `memoryStatus` で受け取り、「候補の確認」へ降りるリンクを出せるようになります（前提台帳P18）。渡されなければ「記憶の整理：未接続」と出し、候補の件数を0件とは出しません。Personal Webは結果を受け取る置き場が無いため、この表示になります。

## Candidate — v0.31.0（npm公開前）

判断の解決で、判断Hookと解決の経路・サービスが共有するエラーの型・正規JSON・要求digestを、新しい出口 `@unson/brainbase-mcp/judgment-resolution-contract` として追加します。brainbase-unsonの判断のサービスと同じ実装で、判断Hookの同じ写しもここから読むようにまとめました。OSSの既定の動作は変わりません。

## Candidate — v0.30.0（npm公開前）

Personal Webのナビの「今日」を「判断の履歴」に改め、組織版と同じ名前にします（前提台帳U1）。古いリンク `#today` と `#today?decision=<id>` は、判断の履歴の同じ判断へ転送します。世界の部品は、判断を開くリンクの行き先を `judgmentHref` で差し替えられるようになり、既定は `#value-proofs?decision=<id>` です。

## Candidate — v0.29.0（npm公開前）

所有repoへのチームの文書の書き込みの検査（`canonical-document-writer`）、知識の取り込みの提案の検証（`knowledge-capture-preview`）、会議ソースのカタログ（`meeting-source-integration-catalog`）を、新しい出口として追加します。brainbase-unsonの部品を処理を変えずに移したもので、外部のサービスを呼ばず、OSSの既定の動作は変わりません。

あわせて、会議ソースの接続ごとの同期（`meeting-source-connection`）が、期限の切れたアクセストークンをrefresh tokenで更新するよう直します。これまでは更新せずに同期が失敗していました。

## Candidate — v0.28.0（npm公開前）

知識を探す正本（Graph・所有repo・チームのDrive・個人KG・作業場）を、内容の種類と相手から決める部品を、新しい出口 `@unson/brainbase-mcp/knowledge-resolution-service` として追加します。brainbase-unsonの部品を処理を変えずに移したもので、外部のサービスを呼ばず、OSSの既定の動作は変わりません。

組織版への会社権限の部品の移設と、brainbase-unsonでの取り込みは別の段階です。

## Candidate — v0.27.0（npm公開前）

Graphの意味検索に使う埋め込みの生成（Gemini、`gemini-embedding-001:768:v2`）を、新しい出口 `@unson/brainbase-mcp/graph-embedding-provider` として追加します。問いと文書を区別して頼み、長い文を分けて平均します。組織側が保存済みの索引をそのまま使えるよう、モデルIDと次元は版をまたいで変えません。APIキーを渡したときだけ外部のサービスを呼ぶので、OSSの既定の動作は変わりません。

組織版への意味検索の本体の移設と、brainbase-unsonでの取り込みは別の段階です。

## Candidate — v0.26.1（npm公開前）

判断の枠組みの記録で、世界モデルの予測ごとに、何が観測されたら外れか、データで確かめたかを残せるようにします。採用案が確かめて外れた予測に頼るときは、人間へ戻します。記録の応答は、採用案の予測の確認件数を返します。`check` を使わない記録は従来どおりです。

## Candidate — v0.26.0（npm公開前）

世界の都市から、その事業で使う外の道具（社内の運用画面、Drive、GitHubなど）へ出られるようにします。`createWorldView` に任意の `businessExits(business)` を渡すと、都市の詳細と3Dを出せないときの一覧に「この事業の道具」の欄を足し、canvasでは状態を姿で表す駅（明かり・閉じた改札・霧）を区画の門の外に置きます。読めないときは0件として扱わず理由を出し、`https:` とホスト内の相対リンク以外は描きません。状態の言葉は語彙の `exit_states` で持ち主が与えられます。GPUを使えずWebGLがソフトウェア描画になる環境では、場面を作らず一覧で出します。

組織版での道具の台帳・権限・申請と、組織版の画面での表示確認は別の段階です。

## Candidate — v0.25.0（npm公開前）

同じPlaudやTactiqを複数のアカウントでつないでも、資格情報・読んだ位置・全文待ち・失敗・受け渡しが接続ごとに分かれる同期の部品を、新しい出口 `@unson/brainbase-mcp/meeting-source-connection` として追加します。接続の確認は一覧と全文の1ページ目を実際に読み、読めたものだけを能力として返します。同期は全文待ちを保留に残し、取得の失敗を「新しい会議が無い」と記録せず、同じ全文を二度渡しません。MCPのOAuthは組織接続の共通部品に差し込んで使い、tokenを読み戻し・状態・エラーに出しません。

本物のPlaud・Tactiqでの接続の実測、組織版での接続の記録・画面・定期実行、Manaの受付への受け渡しは別の段階です。

## Candidate — v0.24.1（npm公開前）

通常判断の詳細取得が待機中または失敗した場合も、一覧で取得できた当時の参照を詳細に残します。正本の詳細取得に成功した場合は読み戻した詳細を優先し、未確認の詳細を保存済みの証明として扱いません。部分取得・未接続・取得失敗の通知では、判断履歴画面の「再読み込み」を内容幅で押せるようにします。

npm公開、組織版の依存更新、実ブラウザの表示確認、本番配備と正本の読戻しは別の段階です。この候補の時点では本番画面を検証済みとはしません。

## Candidate — v0.24.0（npm公開前）

PlaudとTactiqの会議を、途中で切れない全文として読み出す部品を、新しい出口 `@unson/brainbase-mcp/meeting-source-reader` として追加します。MCPのツールを呼ぶ関数を受け取るだけで、接続・認証・保存先は持ちません。全文は最後のページまで読めたときだけ全文として返し、認可切れ・プランや許可の不足・取得枠・時間切れ・生成待ち・途中停止は、理由と次に試す時刻とともに返します。Tactiqの全文の取得枠（1時間に異なる会議10件）は呼ぶ前に数えます。録音サービスの要約は全文とは別に返します。

実アカウントでの読み出しの記録、組織版での接続と同期、Manaの受付への受け渡しは別の段階です。

## Candidate — v0.23.9（npm公開前）

知識・判断の一覧に種類・範囲・有効状態を添え、選択した項目の本文・出典・適用範囲・変更履歴へ進める階層を整えます。モバイルでは選択中の詳細へ移動する導線を表示します。詳細や履歴の取得に失敗した場合は正本未確認として再試行を示し、取得できるまで版の変更や失効を実行できません。検索結果が空または利用できないときは、前の選択と詳細を残しません。

Worldで事業・仕事・判断などの記録を読めない場合は、取得できた件数を総数として扱わず「件数未確認、0件とは確認できない」と表示します。ホスト全体が利用できない理由は対象欄ごとに折りたたんで確認できます。npm公開、組織版の依存更新、実ブラウザの表示確認、本番配備と正本の読戻しは別の段階です。この候補の時点では本番画面を検証済みとはしません。

## Candidate — v0.23.8（npm公開前）

Worldに任意の全画面キャンバス表示を追加します。都市の選択、空の切替、右端の区画詳細、地図上の仕事に追従する詳細、キーボード・タッチの操作経路を共通UIで提供します。取得失敗・一部取得・未接続と、仕事の記録上の要確認を区別します。既存の標準表示と正本の読取境界は維持します。

npm公開、組織版の依存更新、実ブラウザの表示確認、本番配備と正本の読戻しは別の段階です。この候補の時点では本番画面を検証済みとはしません。

## Candidate — v0.23.7（npm公開前）

Taskに任意の `completion_contract` を追加し、ゴールと一意な条件ID・条件本文を作成・取得・更新・一覧・検索で保持します。既存のversion/CAS・冪等性・監査を適用し、空・重複・不正型・未知項目・過大入力を拒否します。条件別の証拠照合、完了遷移の保護、Hostの停滞・予算制御は今回の範囲に含めません。

## Candidate — v0.23.6（npm公開前）

判断履歴の取得済み件数と全件数を区別します。全件数が未確認の場合は取得済み件数として示し、検索結果・ページ分割・総数不明の空応答も区別します。取得元や取得上限は変更しません。

## Candidate — v0.23.5（npm公開前）

明示的にprivate ACLを持つ哲学は、保存済みの所有者と履歴のACLを照合して読み取ります。共通Graph writer契約は同じ所有者、空の追加reader/writer、正確なversion、選択済みprojectへの適用を要求します。ACLのない既存の哲学は従来の扱いを維持します。Host側の保存には独立した保護migrationの適用が必要です。

## Candidate — v0.23.4（npm公開前）

判断履歴へ、呼び手が明示した公開用の要約と理由を厳密な入力として記録し、公開用digestを返す契約を追加しました。回答やツール出力から公開内容を推測せず、既存の全体digestにも公開入力を含めます。npm公開、利用側Hostの依存更新、実行中のHostでの確認は別に実施します。

## Candidate — v0.23.3（npm公開前）

通常の判断履歴を共通契約から読み取り、参照・行った判断・実行結果を期間と検索で確認できるAPIとUIを追加しました。未接続・取得失敗・確認済みの空は別状態で表示します。npm公開、利用側Hostの依存更新、実行中のHostでの確認は別に実施します。

## Candidate — v0.23.2（npm公開前）

Graph本文を読むための公開field pathとして`content`を明示し、`body`はソース投影が公開している場合だけ指定するよう、知識検索の案内を修正しました。npm公開、利用側Hostの依存更新、実行中のHostでの確認は別に実施します。

## Candidate — v0.23.1（npm公開前）

知識検索の時間予算を、lookup生成時ではなく最初の有効な取得予約から開始します。時間切れの予約は結果不明として残し、遅延結果で終端を再開しません。npm公開、利用側Hostの依存更新、実行中のHostでの確認は別に実施します。

## Candidate — v0.23.0（npm公開前）

判断に使う哲学・目的・世界モデルの本文を取得する共通APIを追加します。現在のcatalogのdigestと選択した参照を照合し、古いcatalog、不明な参照、本文不足を拒否します。既存の `@unson/brainbase-mcp/judgment-frame` から利用できます。参照と本文を確認するAPIであり、適切な記録の選択や判断への適用の品質はホストと実例で確認する必要があります。npm公開と利用側の依存更新、実行中のホストでの確認はそれぞれ別に実施します。

## Candidate — v0.22.6（npm公開前）

目的・哲学・世界モデルを、プロジェクト別の箱ではなく内容別にまとめる共通表示を追加します。各項目に所属を添え、正本の範囲・ID・版・digestが一致する組織共通記録は一度だけ表示します。全体の目的は行を選ぶと詳細を開き、変数参照は元のcatalog内で解決します。取得失敗は未確認として残します。npm公開と組織版の依存更新、本番画面の確認はそれぞれ別に実施します。

## Candidate — v0.22.5（npm公開前）

Objective画面の保存を、ホストの正規Graph草案writerへ接続できるようにします。信頼済みの本人とproject scopeからprivateな草案を作り、更新時の版競合と保存後の版・digestを確認します。ホスト側の接続と、一般のGraph読取経路でもprivate ACLを守る確認が必要です。接続されていないホストでは保存を有効にしません。

未設定の評価期間、連打、キャンセル後や選択変更後の古い保存結果を扱う共通UIも修正します。MCP SDKは既存の公開前監査を通すため、修正済みの1.31.0以上を要求します。npm公開、ホストの移行・配備、認証付き画面のreadbackは別々に確認し、この候補の時点では本番対応済みとしません。

## Candidate — v0.22.4（npm公開前）

選択済みプロジェクトの詳細と補足情報を一覧と並行して読み、一覧で対象を確認してから表示します。一覧の失敗・対象不在・選択変更では古い読み取りを適用しません。公開口は変わらないためpatchにします。npm配布と外部照合、本番での全表示時間の確認はそれぞれ別に行います。

## Candidate — v0.22.3（npm公開前）

世界の区画で、大通りが庁舎前の広場の下まで伸び、同じ高さで重なってちらついていたのを直します。大通りは広場の手前で止め、区画の数が多くても最初の列の現場が広場にかからないよう広場と庁舎を奥に置きます。公開口は変わらないためpatchにします。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.22.2（npm公開前）

0.22.1で、世界の画面がホストから渡されたdocumentにイベントの登録口（`addEventListener`）がある前提になり、イベントの無いdocumentで画面を組み立てると初期化に失敗していました。登録口が無いときは、タブから戻ったときの読み直しだけを止めて画面は描くようにします。公開口は変わらないためpatchにします。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.22.1（npm公開前）

世界の区画が記録から育ち、変化に応えるようにします。区画に入ると、この閲覧者が前回見たときから変わったこと（家が建った、道がつながった、雑草が生えた など）を街の言葉で出し、変わった区画に光の柱を立てます。区画を開いたまま別のタブから戻ると、仕事を読み直して変化を返します。完了して出典・成果の記録がある仕事を本設の建物、記録の無い完了をプレハブとして描き、本設の建物の数で区画が更地・村・町・街・都市と育ちます。点数は作りません。公開口と配信するファイルは変わらないためpatchにします。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.22.0（npm公開前）

会議・議事録・版・確認を、Google カレンダーやGitHubなどの外部連携なしで扱えるようにし、会議一覧、本文、版履歴、確認状態をOSSの共通画面から読み戻せるようにします。Brainbase内保存と会社が選んだ外部保存先は同じ会議・議事録として扱い、保存先の接続と会社ごとの配置はホストへ委譲します。議事録の特定版から判断・Task候補と採用対象を辿る系譜を持ち、訂正版の影響、取得不能、権限不足、digest不一致を現在の認可で確認します。公開口が増えるためminorにします。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.21.2（npm公開前）

世界の画面で、何も選んでいないときの右の欄に事業ごとの「区画に入る」ボタンを並べ、都市の名札からも区画に入れるようにします。名札や建物にマウスを乗せると「区画に入る ›」と出ます。区画の中も全体図と同じ空・光・道路・建物の質感で描きます（ホストは `ui/world/world-scenery.js` も配信します）。公開口は変わらないためpatchにします。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.21.1（npm公開前）

判断への適用条件が未記録の旧形式哲学を判断用一覧から除き、「目的と現状」の取得失敗を修正する候補です。元の記録と個別取得の厳密な検証は維持します。

## Candidate — v0.21.0（npm公開前）

世界の都市を選ぶと区画の中に入り、事業の仕事（タスク）が通りに面した現場として建つようにします。業務の状態（進行中・待ち・完了など）と、記録から把握できていないこと（担当の未接続、出典リンクなし、成果物の記録なし、見直し予定超過）を分け、取得失敗・権限外・実際の0件を混同しません。タスクに「何のための仕事か」の短い言葉（`purpose_label`）を1つ持たせ、区画を言葉ごとの通りに分けます。`@unson/brainbase-mcp/world` の公開口が増えるためminorにします。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.20.0（npm公開前）

プロジェクト概要の共通UIを拡張し、「このプロジェクトについて」から「次に確認すること」、プロジェクトに直接紐づく資料、関連資料の順で、確認の優先度と資料の関係を読み取れるようにします。資料の直接・関連、本文取得済み・未取得、確認済みの空・取得失敗を区別します。`@unson/brainbase-mcp/ui/project-overview` を公開し、組織版は自身のGraph投影と認証・許可範囲を渡して利用します。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.17.0（npm公開前）

プロジェクト一覧・詳細にアイコンを表示し、PNG/JPEG/WebP画像の登録・変更・削除をできるようにします。組織版と共用する `@unson/brainbase-mcp/ui/project-icon` を公開します。未登録時は名前の頭文字を表示します。公開する部品と関数が増えるためminorの0.17.0にします。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.16.0（npm公開前）

Personal Webが本人のトークンで組織のGraphを読み取る検証用の経路（C1）を外します。`web:serve` の `--organization-graph` と `--organization-web` は無くなり、渡すと案内つきで失敗します。Personal Webは手元のGraphだけを描き、組織のGraphは組織版で見ます。公開していた `openInMemoryGraph` や `readOrganizationJudgments` などの出口も無くなるので、版を0.16.0に上げます。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.15.7（npm公開前）

世界の建物・地面・街並みの作りを上げます。地面と海は繰り返しの絵柄をやめて縞を無くし、窓は壁だけに付け、事業の種類ごとに建物の形を作り込み、都市を街区に、道を歩道つきのアスファルトにし、夜は街灯の光だまりを出します。建物の形・高さ・明かりの意味は変えません。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.15.6（npm公開前）

世界を街の景色にします。都市の外側に陸・海・山並み、広場に噴水、道に並木と街灯を描き、空は時刻に合わせて変わります（固定もできます）。完了した案件は記念の公園になり、前回開いてから動いた都市と広場の建物に光の印が出ます。景色はデータを表しません。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.15.5（npm公開前）

世界の都市の読み方を分けます。都市の広さは進行中の案件の数、目印の建物の高さと窓の明かりは最近30日の動き（その事業の決定と、置かれた判断）で決めます。完了・終了した案件は更地のまま残し、広さには数えません。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.15.4（npm公開前）

世界の画面で、案件が1〜3件の事業を描くときに区画の置き場が無く、描画が止まってそれ以降の事業も描かれなかった不具合を直します。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.15.3（npm公開前）

世界の画面を、組織版でも同じ部品のまま載せられるようにします。組織のGraph APIが返すプロジェクトと用語の記録から世界を描く純関数を `@unson/brainbase-mcp/world` に公開し、画面にはプロジェクトを開く行き先をホストが渡せる口と、判断の記録が未接続であることの表示を加えます。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.15.2（npm公開前）

Canonical Taskの共通CRUDに、ホストのpolicyが指定する保存scopeを加えます。読み取り・変更・競合の読み戻し・操作の再実行・監査まで同じscopeを渡し、別scopeの結果の再利用を拒否します。組織の認証とDBの分離predicateはホストが持ち、scopeを指定しないローカル利用の契約は維持します。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.15.1（npm公開前）

知識取得の継続（`@unson/brainbase-mcp/knowledge-continuation`）で、質問を初回の有効な計画で固定し、試行をモデルが付けた `attempt_id` で識別するように直します。目的ベースのlookup（`@unson/brainbase-mcp/knowledge-lookup`）のfinish応答は、根拠を挙げていない必須欄だけを `missing_fields` に示します。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.15.0（npm公開前）

Foundationの草案を採用するMCPのtool `foundation_adopt`（`@unson/brainbase-mcp/foundation-authenticated-tools`）を加えます。採用者が `foundation_read` で確かめた版とdigestを渡し、正本APIの採用の経路を呼びます。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.14.0（npm公開前）

Foundationの草案を、判断と評価に使える版にする「採用」の書き込みの検査（`validateFoundationGraphAdoption`・`normalizeFoundationGraphAdoption`、`@unson/brainbase-mcp/foundation-graph-write`）を加えます。採用者が確かめた版と中身のまま次の版を作り、実行への使用は含めません。誰が採用できるかの照合はホストが行います。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.13.0（npm公開前）

予約と実行開始が照合する問題のスナップショットを、HTTPで作って読み戻す入口（`@unson/brainbase-mcp/judgment-problem-snapshot-http`）を加えます。保存・照合・読み取り方針は既存の処理のままで、主体と参照の照合（Foundationなど）はホストが渡します。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.12.0（npm公開前）

個人KG v1から組織へ共有した記憶を、本人が撤回したときの取消を共通昇格処理（`@unson/brainbase-mcp/knowledge-promotion`）に加えます。審査待ちの申請は「取消済み」になって承認できなくなり、既に組織のGraphに入った事実は撤回済み・検索対象外になります。承認の記録と系譜は残します。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.11.0（npm公開前）

組織の実行hostが、外部作用を自分で持たずに実行を登録できるようにします。登録は検査・予約の開始印・許可の発行までで、外部作用の結果は作用を持つ側が報告します。実行の帰属（本人・代行サービス・委任）を記録し、保存先を差し替えられます。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Candidate — v0.10.15（npm公開前）

判断の枠組みのMCPツール（`brainbase_judgment_frame_catalog`・`brainbase_judgment_frame_record`）の定義と処理を `@unson/brainbase-mcp/judgment-frame` に加えます。呼び出し側はGraphの記録の読み方だけを差し込みます。読み取りの失敗や上限いっぱいの応答では、短い一覧を返さず失敗にします。npm配布と外部照合が完了するまでは公開済みとして扱いません。

## Develop — release前

`develop`には存在するが、v0.10.0の公開範囲に含めていない範囲です。公開サイトの説明更新はpackageの機能追加とは別に配信されます。

- 密集したグラフのラベル重なりを抑制し、近傍を複数の輪に分散
- 関係探索で取得した別プロジェクトの記録を概要へ混入させない
- このページを含む公開サイトの現行化と、公開OSS版・組織版・未完成範囲の表示整理

`develop`にあることは、npmへ公開済み、production ready、組織導入可能という意味ではありません。

## Planned — 未実装または未完成

- outcomeとevaluationを実運用データへ継続接続する運用
- human / agent / committee runnerの運用契約
- authority graphとapproval workflow
- Personal → Project → Organizationのscope promotion
- マルチユーザー、RBAC、監査保持、managed connector、hosted runtime、HA
- 実案件での継続利用とexpert escalation削減の計測

計画文書やacceptance criteriaがあることは、実装や実証の完了を意味しません。

## 現在の製品境界

### OSS Brainbase

- 判断nodeとedgeの意味モデル
- ローカルSSOTとMCP
- 依存関係の検証
- ローカル実行runtime
- version、artifact、replay、evaluationへ進むための共通契約
- personal / project / organization scope primitive

### Organization / Enterprise

同じ判断モデルへ、次の運用機能を追加します。

- 組織identityとdirectory integration
- RBACとauthority graph
- 承認・例外・escalation
- multi-user concurrency
- managed connector
- auditとretention
- hosted runtimeとHA
- cross-project governance

組織版は別の脳を作るのではなく、共通のJudgment DAGへ組織運用上の制約を追加します。

## 公開内容の更新経路

```text
Brainbase GraphのPhilosophy / Decision
        ↓ snapshot hash付きcandidate
人間の承認
        ↓
GitHub PR
        ↓ docs check / build / smoke
merge to develop
        ↓
Cloudflare Pages deploy
        ↓
公開URL readback
```

Graphを直接Webへ表示しません。未承認情報や誤ったcandidateが公開されないよう、PRとCIを必須にします。

詳しい契約は[公開説明の昇格](/reference/cloudflare-pages#brainbase-graphから公開説明を昇格する)を参照してください。
