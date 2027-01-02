---
story_id: story-world-agents-step1-v1
title: 世界の地図から、AIの例外（要決裁・停止）と未確認を、判断の広場を汚さずに見つける（Step 1 最小 MVP）
status: in_progress
created_at: 2026-12-01
implementation_started: true
owner_repository: brainbase
---

# 世界の地図から、AIの例外（要決裁・停止）と未確認を、判断の広場を汚さずに見つける（Step 1 最小 MVP）

## 利用者成果

朝に世界を開く本人として、事業の地図の上で、AIのうち自分の決裁を待っているもの・止まっているものだけがすぐ目に入り、正常に動いているAIは景色に溶けていてほしい。読めなかったAIの状態は「0件」や「待機中」に見えず、未確認と分かっていたい。地図にテスト用の事業が混ざらず、上部の警告は「今動くべき例外」だけが並んでいてほしい。

## 背景

- 佐藤さん承認 `2a`（2026-12-01 11:46 JST、センリツ #718 / クロロ追跡 #719）。設計の正本は追跡 #707「Brainbase 世界ビュー Bot 14 体配置＆4 状態非 LLM 連携（Step 1 最小 MVP 具体設計）」、研究レビューはジン（2026-12-01）。
- 前提台帳 P9（未接続や不明を0件や空に見せない）、P16・D8（直しはOSSの共通UIで行い、組織版でコピーしない）、P17・D9（平常時は俯瞰、例外だけを押して降りられる短い一覧に）。
- 世界の変換に表示フィルタが無く、本番Graphに `lifecycle_status='active'` のまま残る `ZZ Probe 98972`・`agent-live-acceptance-*`・`codex-crud-*` などが都市として描かれていた。
- 上部の一覧（`.bb-world-canvas-quests`）は、今動くべき例外と、ずっと変わらない「未接続」「一部だけ読めた」を同じ重みで5段以上縦に積んでいた。
- 区画の中のAIの頭上ライトは `running: 1.6 > waiting: 1.1` で、正常稼働が最も光る。通り1本ならよいが、地図全体に多数のAIを置くと例外が埋もれる。

## 受入条件

- [x] AC-01: `projectWorldFromGraph`（`projectOrganizationWorld`・`readWorldBusinesses` も）は、Graphを変えずに次の事業を既定で地図から外す。第1層（記録の印）: `lifecycle_status` が `retired`/`merged`/`inactive`/`superseded`、`status`・`operational_status`（組織の記録の `payload.status` も）が `archived`/`completed`/`closed`（事業＝都市のみ。案件の終了は今までどおり空き地として残す）、`is_test === true`、`world_visibility === 'hidden'`。第2層（名前）: コードか名前が `/^zz[\s_-]*probe/i`・`/^agent-live-acceptance-/i`・`/^codex-(crud|lock-probe)/i`・`/(^|[-_])(e2e|smoke|test)[-_]/i` に合う。外した事業の配下の案件も一緒に外す（「親の事業が見つからない案件」に数えない）。
- [x] AC-02: 外した件数を `filtered_out_count` で返し、世界は「テスト用・終了した事業などN件は地図に出していません（記録は消していません）」と説明に出す。`includeTest: true`（手元のWebでは `?include_test=1`）のときだけ外さずに描く。
- [x] AC-03: ホストは `createWorldView` の任意の `worldAgents`（`world-agents.v1`、型は `WorldAgentsResponse`・`WorldAgent`）でAIを渡せる。`zone: 'business'` のAIは担当事業の都市の、広場側の入口に立つ。都市が地図に無いとき（例：`fabrikam-project` が未登録）と `zone: 'hq'` のAIは、都市の環の外側・都市どうしの最も広い隙間に置く「共通本部（AI・Orca投影）」に立つ。広場（「広場（判断：未接続）」）の名札・中身は変えず、AIを置かない。徘徊しない。
- [x] AC-04: 見え方の強さは `needs_you`（アンバーの四角い札「?」・要決裁）＞ `blocked`（朱の八角形の札「!」・停止）＞ `working`（青緑の小さな点、両者より必ず弱い）＞ `idle`（光なし・低コントラスト）。点滅しない。`needs_you` だけ3.6秒で一度のゆっくりした呼吸をし、`prefers-reduced-motion` では完全に止まる。呼吸の最も弱い時も `blocked` より強い。
- [x] AC-05: 鮮度は非対称に劣化させる。`working`（・`idle`）が `stale` なら光を消して灰色にし「最終確認 N分前・最新未確認」。`needs_you`・`blocked` が `stale`（または鮮度未確認）なら強い札を保ったまま「鮮度注意（N分前時点・最新未確認）」を併記し、地面に破線の輪を出す。`state` が `unconfirmed`、`working`・`idle` の `freshness` が `unconfirmed`、`state`・`freshness` が不明な値（契約外の鮮度は明示の `stale`・`unconfirmed` と区別し、`needs_you`・`blocked` でも強い札や要決裁の件数にしない）、取得失敗、契約外の答えは灰色の破線で「稼働未確認／0件とは確認できません」とし、`idle` や0件に丸めない。
- [x] AC-06: AIを押す（名札・一覧の行も）と右の引き出しに最小カードを出す。最大5項目（名前・役割・所属／投影状態と最終確認時刻／非機密の1行要約／降り口1本／出典「出典: Orca 実行状態投影（Brainbase 判断記録とは別系統）」）。降り口は `drilldown.available === true` かつ `https:` かホスト内のリンクのときだけ押せる。それ以外は押せない見た目で `unavailable_reason` を出す。承認・書き換えのボタンは置かない。
- [x] AC-07: 左下「世界のいま」に、事業の件数と合算せず、別の行で「稼働中のAI（Orca投影）: M / N」（要確認・停止・未確認が1件以上のときだけ件数を添える）と出典を出す。
- [x] AC-08: `worldAgents` を渡さないとき、`null` を答えたとき（ホストの機能フラグOFF、`fetchWorldAgents` が404を受けたとき）は、AIに関するものを何も描かず、読みに行かない。AIの読込は任意で、答えを待たずに地図を描き、あとから答えたAIを足す（答えない・失敗は未確認）。
- [x] AC-09: キャンバス表示の上部は、今動くべき例外（Tier A）を最大3行まで出す。AIはこの中で「AI（Orca投影）：確認待ちN体・停止中N体」の1行だけ（0件なら出さない）。常態の制約（Tier B：判断の記録：未接続、記憶の整理：未接続、仕事：未接続、仕事が一部だけ読めた事業、親の事業が見つからない案件）と、上限を超えた例外は、1行のチップ「計器の制約 N件 ▾」「ほかの確認 N件」にまとめ、押すと理由ごと全部開く。隠さない。読込の失敗が今起きているとき（事業・判断の記録・仕事の要約・AIの読込失敗）は、チップを自動で開く。
- [x] AC-10: `WORLD_CANVAS_PRESENTATION_VERSION`（`brainbase.world-canvas.v1`）、既存の書き出し、世界の静的ファイル一覧（`createWorldExtension().uiFiles`）は変えない。新しいファイルを足さない。

## 範囲外

- `GET /api/extensions/world/agents` の実装、組織・メンバー境界、`needs_you` のマスク（組織版 `brainbase-organization` の責任。§3）。
- 収集側（`brainbase-unson` の名簿14体化、クォータ検知）。
- 区画の中（`world-district.js`）のAIライトの強さ。通り1本の中では今のまま。
- `記録の要確認` の都市内への降格（Tier C、Step 2）と、AIの事業間の移動（`current_project_code`、Step 2）。
- 世界からの承認・書き換え。
