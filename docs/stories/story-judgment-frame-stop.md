---
story_id: story-judgment-frame-stop
title: Stopで判断の枠組みがそろったかを確かめ、一覧のdigestを外から受け取れるようにする
status: in_progress
created_at: 2027-01-03
implementation_started: true
owner_repository: brainbase
depends_on:
  - story-judgment-frame-evidence-common
---

# Stopで判断の枠組みがそろったかを確かめ、一覧のdigestを外から受け取れるようにする

## 利用者成果

組織版のHostを作る開発者として、枠組み（哲学・目的・世界モデル）が必要なturnを、OSSのHostのStopで止めたい。いまの公開版のHostは、枠組みの一覧・本文・記録の呼出しを残さず、Stopでも確かめない。`hasCompleteJudgmentFrame` は公開されているが、どこからも呼ばれていない。

2ターン目以降で一覧を読み直さない場合も、同じ会話で読んだ一覧なら完結にしたい。組織版では、その一覧のdigestをサーバーが持っている。

## 最小仕様

- `judgment-host` のoptionに `judgmentFrame` を足す。無いときは、PostToolUseもStopも今までと同じ。
- `judgmentFrame` があるとき、Hostは `brainbase_judgment_frame_catalog`・`brainbase_judgment_frame_read`・`brainbase_judgment_frame_record` の呼出しを、turnの `<turn>.frame-evidence` に残す。残すのは参照とdigestだけで、本文・案の名前・理由は残さない。完了の受領記録が束ねる出来事の集合には入れない。
- 同じ `tool_use_id` の同じ呼出しは1件として扱う。中身が違えば `judgment_frame_event_conflict` で止める。
- Stopで `required(context)` が true を返したturnは、`hasCompleteJudgmentFrame` で完結を確かめる。足りなければ1回だけ差し戻す（`block_kind: 'judgment_frame'`）。差し戻したあとも足りなければ `judgment_frame_incomplete` で止め、完了の受領記録を書かない。
- `sessionCatalogDigests(context)` があれば、その値を同じ会話で読んだ一覧のdigestとして使う。無ければ、Hostの記録にある同じ会話のほかのturnから集める。digestの形でない値は `judgment_frame_session_catalog_digests_invalid` で止める。
- 組織・本人・会話の照合は、digestを渡す側が行う。OSSのHostは、渡された値を同じ会話のものとして扱う。

## 受入条件

- [x] AC-01: `judgmentFrame` が無いとき、枠組みのtoolを呼んでもStopの結果は変わらない。
- [x] AC-02: 一覧・本文・記録がこの順でそろったturnは完了する。
- [x] AC-03: そろわないturnは1回だけ差し戻し、2回目は完了の受領記録なしで止める。
- [x] AC-04: 記録のあとの本文取得、失敗した取得、本文の改変、別のdigestでの取得は数えない。
- [x] AC-05: 2ターン目で一覧を読み直さなくても、同じ会話で読んだdigestなら完了する。別の会話で読んだdigestは使わない。
- [x] AC-06: `sessionCatalogDigests` を渡したときは、Hostの記録ではなく渡された値を使う。
- [x] AC-07: そのturnで一覧を読み直したときは、その一覧のdigestだけに合わせる。

## 範囲外

- 組織版のadapter（`hook-http-adapter.js`）から `judgmentFrame` を渡す変更。OSSの公開版を取り込んでから行う。
- ADR-003のポート（#1305・#1309・#1317）のmainへの移植。
- 一覧の中身やtoolの説明文の変更。npm公開と配備。

## 検証

- `npx vitest run tests/judgment-host-frame-stop.test.ts tests/judgment-frame-evidence.test.ts`
- `npm run typecheck`・`npm run build`・`node scripts/check-file-line-ratchet.mjs`
