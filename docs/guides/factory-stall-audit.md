# 工場監査の N1〜N3 を1回実行する

ビルド済みの Brainbase チェックアウトで実行する（初回は `npm ci`）。

```sh
node dist/cli.js factory:stall --url http://localhost:31095/stall.json
```

`data.json` の URL も指定できる。その場合は同じディレクトリの `stall.json` を取得する。
データ全体の独自解釈や entity の補完はせず、`measurement_scope: stage_sensor_only` として、既存の候補 DAG の N1 → N2 → N3 を順に実行する。
取得には20秒の期限を設ける。常駐処理・履歴・介入・復旧判定は追加しない。

- `n1.status` と `n1.stage_metrics`: センサーの署名・鮮度・欠測を検査した全工程の計測。
- `n2.clusters`: breach の工程ごとの件数。1件は `SINGLE_OPS`、2件以上は `STRUCTURAL_GAP`。単一回なので `repeat_ticks` は1。
- `n3.focus`: breach の待ち時間 × 件数から選んだ最大の詰まり。詰まりがなければ `null`。
- `n1.status: OBSERVATION_BLIND` の場合は `blind_reasons` を確認する。N2・N3 は停止し、分類や選択を推測で補わない。
- 終了コードは正常な判定が0、観測不十分が2、URL・HTTP・JSONなどの実行失敗が1。判定結果は標準出力の JSON、実行失敗は標準エラー。

鮮度は監査を実行した現在時刻を基準に検査する。古い観測を現在の正常な観測として扱わず、入力の署名・時刻・エラーは修正しない。
この入口は候補 DAG の読み取り実行であり、Orca の自動化設定は別途利用者が行う。
