# 開発判断: 判断ゲートに、見出しを出さない1回で済む型を足す（既定は off）

- story_id: `story-rfc-004-compact-non-exposed-v32`
- 日付: 2026-12-03
- 根拠決定: RFC-004。佐藤さんの GO「1」（2026-12-03 10:33 JST）。依頼は Itsaplan UNS-8660。

## Story

Brainbase の判断フックを使う人として、判断が要る依頼でも、答えの本文に決まった見出しの塊が並ばず、短く読みやすい答えがほしい。確かめる中身は今の v3.1 より落としたくない。

## 背景

Exp-12（36回）と Exp-12B（28回）の計64回の実験で、見出しを出さずに内部だけで確かめる型（Arm B'）は、今の4段の型（Arm C）より監査の合格率が高く（Claude 監査 90% と 70%）、本文の文字数は約4分の1（669.6字と2,708.5字）だった。ツールの答えが欠けたり食い違ったりする場面（M1〜M4）でも8/8で同じ結果になり、応答は1.64倍速かった。

## 受け入れ条件

1. `reasoningGateMode`（環境変数 `BRAINBASE_JUDGMENT_REASONING_GATE_MODE`・CLI の `--reasoning-gate-mode` を含む）に `compact_non_exposed_v32` を足す。
2. 指定しないときの出力は今と1文字も変わらない。`v3.1` を使う既存のモードの文面と、既存の試験も変えない。`REASONING_GATE_MODES` の中身も変えない。
3. `compact_non_exposed_v32` を選んだときだけ、v3.2 の指示を差し込む。指示には次の3つを入れる。
   - 日常の低リスクな依頼では確かめを飛ばして短く答える。
   - 判断が要る依頼では4点（方針の境界、真因と誤前提、反証条件と次の一手、事実・推測・未確認の区別）を内部だけで確かめ、本文に定型の見出しを出さない。
   - ツールの答えが欠けたり食い違ったりしていれば、結論の前に取り直す。
4. v3.2 の指示には、v3.1 の4ブロックの見出しを強いる文を入れない。
5. 知らない値を指定したときは、今と同じく `judgment_reasoning_gate_mode_invalid` で止まる。
6. 確認の質問だけを返す回では、v3.1 と同じく指示を差し込まない。
7. 公開済みの型と関数を変えない。`ReasoningGateMode` は v3.x の3値のまま、`resolveReasoningGateMode()` の引数・戻り値・v32 を拒む挙動も今と同じにする。v3.2 は追加の `SupportedReasoningGateMode`・`resolveSupportedReasoningGateMode()`・`SupportedJudgmentHostOptions` から選ぶ。記録は `docs/releases/unreleased-reasoning-gate-v32-additive.md`。

## Spec

`tests/judgment-reasoning-gate-v32.test.ts` が条件1〜6を、`tests/judgment-host-public-types-compat.test.ts` がビルド済みの公開型で条件7を確かめる。既存の `tests/judgment-reasoning-gate.test.ts` は変えずにそのまま通る。

## Scope OUT

- 既定値を変えること。npm への公開。権限・認証の処理。PR #1131 に関わるコード。
- v3.2 と会話中の世界モデル（`compact_4block_with_wm`）の組み合わせ。
