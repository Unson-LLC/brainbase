# 世界のAI投影と表示フィルタ v1（Spec）

Story: `docs/stories/story-world-agents-step1-v1.md`

## 境界

- 世界は読むだけ。AIの状態はホストが算出した投影（`world-agents.v1`）で、Brainbaseの判断記録ではない（`is_canonical_judgment: false` でない答えは描かない）。
- 組織・メンバーの境界と `needs_you` のマスクはホストのサーバー側の責任。OSSの世界は受け取ったものを描くだけで、状態を推測しない。
- 表示フィルタは投影のみで、Graph・DBの記録を変えない。

## 契約

- `src/world-extension.ts`
  - `projectWorldFromGraph(graph, now?, { includeTest? })` → `WorldBusinessProjection` に `filtered_out_count: number` を追加。
  - `worldProjectFilterReason(entity, { top })` → `'lifecycle' | 'archived' | 'test_flag' | 'hidden' | 'test_name' | null`、`WORLD_TEST_PROJECT_PATTERNS`。
  - `WORLD_AGENTS_CONTRACT_VERSION = 'world-agents.v1'`、`WorldAgentsResponse`、`WorldAgent`（設計 #707 §1.3）。
- `src/organization-graph-web.ts`: 事業の記録の `operational_status`・`status`（`record_status`）・`is_test`・`world_visibility` を投影の `metadata` に残す。
- `ui/world/world-view.js`
  - `createWorldView({ …, worldAgents })`、`fetchWorldAgents(fetcher, path?)`（404 → `null`、それ以外の失敗 → 例外）。
  - AIの読込は任意で、世界の描画を待たせない。事業と判断が読めたら地図・一覧・仕事の要約をすぐ描き、AIはあとから答えた時点で同じ世界に足す（共通本部の地面の木を払い、視野を広げる）。`WORLD_AGENTS_READ_TIMEOUT_MS`（15秒）で答えない・失敗したときは「稼働未確認／0件とは確認できません」。
  - `worldBusinessesPath(search?)`: ページの `?include_test=1` を事業の読込（`/api/extensions/world/businesses?include_test=1`）へそのまま渡す。無ければ付けない。
- `ui/world/world-work-rail.js`（純粋関数）: `normalizeWorldAgents`、`worldAgentLook`、`worldAgentCityCode`（子案件のコードを親の都市に寄せる。地図の配置とカード・一覧が同じ規則を使う）、`WORLD_AGENT_LOOKS`、`worldAgentCounts`、`worldAgentPulseLine`、`worldAgentStateText`、`placeWorldAgents`、`worldAgentCardBlocks`、`WORLD_AGENT_SOURCE_TEXT`。
- `ui/world/world-canvas-ui.js`: `createWorldCanvasUI({ questLimit })`、`addNote({ tier: 'constraint', incident })`。`questLimit` 既定は無制限で、部品単体の振る舞いは今までどおり。

## 見え方の決定表

| state | freshness | look | 光 | 札 | 補足 |
|---|---|---|---|---|---|
| needs_you | fresh | needs_you | 1.8（呼吸 0.82〜1.0倍） | 四角「?」アンバー | |
| needs_you | stale / unconfirmed | needs_you | 同上 | 同上 | 鮮度注意＋破線の輪 |
| needs_you / blocked | 不明な値・欠落（契約外） | unconfirmed | 0 | なし | 灰色・破線の輪・0件とは確認できません。要決裁・停止に数えない |
| blocked | fresh | blocked | 1.3 | 八角形「!」朱 | |
| blocked | stale / unconfirmed | blocked | 1.3 | 同上 | 鮮度注意＋破線の輪 |
| working | fresh | working | 0.45 | 小さな点 | |
| working / idle | stale | stale | 0 | なし | 最終確認 N分前 |
| idle | fresh | idle | 0 | なし | |
| unconfirmed・不明 | 任意 | unconfirmed | 0 | なし | 灰色・破線の輪・0件とは確認できません |
| working / idle | unconfirmed | unconfirmed | 0 | なし | 同上 |

## 検証

- `tests/world-extension.test.ts`（表示フィルタ5件）、`tests/ui/world-agents.test.mjs`（23件）、`tests/ui/world-agents-scene.test.mjs`（7件、実際のシーン。AIの読込が答えないままでも地図を描く・あとから答えたAIを足す）。世界のUI試験一式。
- 実ブラウザ（Chromium、SwiftShader、1400×860）で、AIあり・`null`・取得失敗の3通りを見本データで確認した。
