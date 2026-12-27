---
story_id: story-people-and-companies-project-roles-v1
title: 人物詳細に、閲覧できる案件の役割（RACI）と「あなたとの関係」を出す
status: in_progress
created_at: 2026-12-09
implementation_started: true
owner_repository: brainbase
---

# 人物詳細に、閲覧できる案件の役割（RACI）と「あなたとの関係」を出す

BB-225（P0-PREQ 3-2）の OSS 共通UI分。組織版 BFF（`brainbase-organization` の `apps/web/organization-graph.mjs`）の拡張は BB-220 後続の別工程で、ここには含まない。

## 利用者成果

組織版で人物を開いた人として、その人が閲覧できる案件でどの役割と責任範囲を持つか、自分と同じ案件でそれぞれがどの役割か、所属や役割の理由と出典を知りたい。記録が無いのか読めなかったのかを取り違えずに判断したい。

## 範囲

- OSS 共通部品 `ui/people-and-companies-view.js` と `ui/graph-view-shared.js` の `provenanceSummary()`。CSS は変えない（既存の `bb-pc-relation*` と `bb-ws-notice` を使う）。
- 部品は認可しない。BFF が閲覧者のセッションで絞り込んだ結果だけを描く。組織のロール名を部品に持たない。
- 範囲外：人と人の直接の関係、一覧の新しい列、別記録の議事録本文の展開、認証・認可・DB の変更。

## 受入条件

- [x] AC-01: 人物の `member_of` を相手の種類で分ける。会社（`counterpart.type === 'org'`）は「所属（会社）」に出し、「所属を終える」は有効な会社所属にだけ出す。プロジェクト宛ては「関わるプロジェクト」に出す。相手の種類が会社でも案件でもない（未解決を含む）ものは「所属（会社）」に「相手が会社か確認できない記録です」と添えて出し、終えるボタンは出さない。
- [x] AC-02: `projectRoles` / `projectRolesStatus` が無い旧応答では、これまでどおり関係から「関わるプロジェクト」を出す。
- [x] AC-03: `projectRoles` があるとき「関わるプロジェクト・役割（RACI）」に、案件・種類（RACI / プロジェクト所属 / 参加）・有効期間・理由・出典を出す。`kind === 'raci_assignment'`（および `participation`）では役割・責任範囲も出し、欠けたものは「役割: 未登録」「責任範囲: 未登録」「理由: 未登録」「出典: 未登録（組織のGraph記録）」と出す。一方、役割・責任範囲の唯一正本は `raci_assignment` であるため、`kind === 'project_membership'`（バッジ：`プロジェクト所属`）では「役割: 未登録」「責任範囲: 未登録」を表示せず、同プロジェクト（同一 `projectId`、無ければ `projectCode` / `projectName` で一致判定）に有効な `raci_assignment` が 0 件の有効な所属行にだけ補助注記として「RACI役割: 未割当」を出す（同プロジェクトに有効な `raci_assignment` が 1 件以上あるときは重複注記を出さず RACI 行に委ねる）。出典の無い項目と、種類の無い出典は組織のGraphの記録として扱う。`active: false` は「終了」として分ける。会社所属（`person -> org` の「所属（会社）」）は別ブロックとして既存どおり維持する。
- [x] AC-04: `complete` で 0 件のときだけ「関わるプロジェクト・役割の記録はありません。」。`partial` / `unknown` / 状態なしは「一部を読み取れませんでした」と出し、0 件に見せない。形が不正なら表示できない旨を出し、ページの他の部分は残す。
- [x] AC-05: `viewerRelation` の 5 状態を分けて出す。`self` は比較を出さない。`shared_projects` は同じ案件と両名の役割（欠けは「役割未登録」）。`no_shared_projects`・`viewer_unlinked`・`unavailable` はそれぞれ別の文言。未知の状態、空の `sharedProjects`、形の不正は「形式が不正」と出し、どの状態にも見せない。
- [x] AC-05b（Codex R1）: `projectRoles` と比較の役割の `kind`、案件の出典の `sourceKind`（既知の出典の種類）・`sourceStatus`（`present` / `missing`）は、文字列かつ許可した値だけを受ける。配列や `constructor` のような値はその1ブロックだけを「形式が不正」とし、ページの他の部分と別のブロックは残す。描画中の想定外の失敗もそのブロックで止める。
- [x] AC-05c（Codex R1）: 比較の役割に登録済みと未登録が混ざるときは「説明責任・役割未登録」のように未登録も出す。会社所属は、役割（`role`、無ければ `roleCode`）が登録済みのときだけ「役割: ○○」を出す。未入力なら、`roleCode` キーの有無にかかわらず役割の行を出さない（BB-220）。会社所属の理由・出典の表示は変えない。
- [x] AC-06: 辺の `reason` があれば「理由: …」、`null` なら「理由: 未登録」。キーが無い旧応答では出さない。
- [x] AC-07: 出典の `sourceStatus: 'missing'` は「出典: 未登録（組織のGraph記録）」。`organization_graph_record` の `sources` は許可したキー（`label`・`title`・`kind`・`ref`・`path`・`url`・`recorded_at`）だけを1行の文字で出す。日付は `recorded_at` だけから読み、`recordedAt` は使わない。URL は `http:` / `https:` だけ、リンクにはしない。URL は値全体を解析・正規化（非 ASCII はパーセントエンコード）してから、表示する文字列を切る。表示する値は、URL もそれ以外の値も、省略記号「…」を含めて1つあたり160字以内にする（160字以内ならそのまま。超えるときは159字以内に切って省略記号を付け、URL では境界にかかる `%XX` を丸ごと外す）。URL 以外の値の字数は Unicode のコードポイントで数え、絵文字などを途中で割らない。複数の値をつないだ行全体には別の上限を設けない。制御文字（C0 の U+0000〜U+001F、DEL の U+007F、C1 の U+0080〜U+009F）は、続いたものをまとめて1つの空白にする。入れ子や他のキーは出さない。
- [ ] AC-08（BFF・配備後）: 権限外案件・期限切れ辺・別記録の本文が画面と BFF の JSON の両方に出ない。3-C の Claude Code 自然文と同じ対象で一致する。

## BFF が返す形（サンプル）

`GET /api/graph/entities/:id` の既存の応答に、次を省略可で足す。

```json
{
  "status": "ok",
  "entity": { "id": "person-tanaka", "type": "person", "name": "田中 太郎", "aliases": [], "digest": "…" },
  "outgoing": [
    {
      "id": "edge-1", "relation": "member_of", "direction": "outgoing", "digest": "…",
      "role": "事業開発部長", "roleCode": null, "reason": "2026年1月の辞令",
      "counterpart": { "id": "org-acme", "type": "org", "name": "Acme", "active": true, "digest": "…" },
      "provenance": {
        "sourceKind": "organization_graph", "sourceId": "row-1", "sourceStatus": "present",
        "reference": { "status": "resolved", "kind": "organization_graph_record",
          "sources": [{ "label": "人事発令", "path": "hr/2026/notice.pdf", "url": "https://example.com/n", "recorded_at": "2026-01-04" }] }
      }
    }
  ],
  "incoming": [],
  "projectRoles": [
    { "projectId": "pj-atlas", "projectCode": "atlas", "projectName": "Atlas導入", "kind": "raci_assignment",
      "role": "実行責任", "roleCode": "R", "authorityScope": "導入計画の確定", "active": true,
      "validFrom": "2026-01-01T00:00:00.000Z", "validTo": null, "reason": "9月定例で指名",
      "provenance": { "sourceKind": "organization_graph", "sourceStatus": "missing", "reference": { "status": "none" } } }
  ],
  "projectRolesStatus": "complete",
  "viewerRelation": {
    "state": "shared_projects",
    "sharedProjects": [
      { "projectId": "pj-atlas", "projectCode": "atlas", "projectName": "Atlas導入",
        "viewerRoles": [{ "kind": "raci_assignment", "role": "説明責任", "roleCode": "A" }],
        "targetRoles": [{ "kind": "raci_assignment", "role": "実行責任", "roleCode": "R" }] }
    ]
  }
}
```

- `kind` は `raci_assignment` / `project_membership` / `participation` のどれか。
- `projectRoles[].provenance.sourceKind` は `user_approved` / `migration` / `import` / `onboarding` / `organization_graph` のどれか（無しも可）。`sourceStatus` は `present` / `missing`。これ以外はその案件ブロック全体を「形式が不正」にする。
- 会社所属の辺で役割を答えるときは `roleCode` キーを必ず付ける（無ければ `null`）。画面は登録済みのときだけ「役割: ○○」を出し、`role` も `roleCode` も無ければ役割の行を出さない。
- `viewerRoles` / `targetRoles` の要素は役割の文字か `{ kind?, role?, roleCode? }`。
- `viewerRelation.state` は `self` / `shared_projects` / `no_shared_projects` / `viewer_unlinked` / `unavailable` のどれか。`shared_projects` は1件以上。

## BFF の認可境界テストに要る負例

部品は描くだけなので、次は BFF 側で確かめる。

1. 権限外案件（例: 閲覧者のロールにその案件が付与されていない場合）は、`projectRoles`・`sharedProjects` の ID・名前・件数のどれにも出ない。「非公開 1 件」のような数も返さない。
2. 開始前（`valid_from > asOf`）・終了済（`valid_to <= asOf`・`ended_at`・`retired`・`superseded`）の辺と `raci_assignment` は、`sharedProjects` と現在の役割に入らない。履歴に残す場合は `active: false`。
3. `source_pointer` / `source_refs` が議事録や別記録を指しても、その本文を取りに行かない。行の `payload` にある参照だけを許可したキーで返す。
4. 出典の無い行は `sourceStatus: 'missing'`（`sourceKind` を空の出典で「組織のGraph」に見せない）。
5. `ctx.personId` が Graph に紐付かない閲覧者は `viewer_unlinked`。0 件の `no_shared_projects` にしない。
6. `readIncidentEdges` / `readCompleteList` の上限到達や一部失敗は `projectRolesStatus: 'partial'` と `viewerRelation.state: 'unavailable'`。0 件にしない。
7. 人と人の直接の辺から `viewerRelation` を作らない。
8. `reason` は `payload.reason` だけ。`context` / `note` / `notes` を混ぜない。

## 検証

- `npx vitest run tests/ui/people-and-companies-view.test.mjs`（`describe('人と会社: project roles and the relation to the viewer (BB-225)')`）
