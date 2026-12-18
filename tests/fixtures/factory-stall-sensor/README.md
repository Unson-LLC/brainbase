# センサー契約の回帰データ

`observation.json` は harness main の
`2feaf5ce5564074484095efd28eb1689037e3efe` にある
`scripts/flow-map/stall/stall_sensor.py` の `detect()` が生成した出力です。
`source-observation.json` を入力し、出力は加工せず保存しました。
外部サービスへ接続せず、同ファイルを Python の importlib で読み込み、
`detect(json.load(open('source-observation.json')))` で再生成できます。
署名は Python のセンサーが生成したものをそのまま検証します。

10 工程、エラー 0 件、runner_queue に 120 分待ちを持ちます。
`oldest_subject`、`note`、待ちのない工程の `oldest_wait_sec: null`、
計測対象外の `throughput_1h: null` を含みます。
欠測は `unknown`、`count: null`、`observed_at: null`、`errors` で区別し、N1 を停止させます。
これはセンサー互換性を確認する合成入力であり、実環境の稼働証明ではありません。

`candidate-cases.json` は brainbase #1320 の head
`5353501b07b1d4f63e8e4f3911d3a665993dce2b` の回帰ケースから、
N1〜N3 が使う入力だけを抽出しました。
