# PR CIの重複実行を取り消す範囲

`adr-index.yml` では、同じPRの同じ検査対象コミットを検査する実行を一つのグループにまとめる。検査対象には、既存のcheckoutが使う `github.sha` を使う。PRではこの値が検査用マージコミットを指す。同じPRでも検査対象が異なればグループが分かれるため、古い実行が後から入っても新しい検査を取り消せない。pushなどPR以外の実行はイベント名・run ID・attemptで分ける。

## 変更前の比較

[developのworkflow](https://github.com/Unson-LLC/brainbase/tree/5a0f1a366c88c2ade2e4f4ef1f0bc638c56273e9/.github/workflows) と [mainのworkflow](https://github.com/Unson-LLC/brainbase/tree/6e99b4eacac359a1f2b9948b045f464e14e4f703/.github/workflows) を照合した。3ファイルともイベント条件とチェック名が一致し、workflow・ジョブのどちらにも `concurrency` がなかった。ADR索引とPR本文チェックはランナー指定が異なり、`develop` のPR本文チェックにはCSS差分検査もある。

2026年12月3日にブランチ保護APIで確認した必須チェックは、両ブランチとも `check-pr-brainbase-line` と `Four public producer contract tests` の2本だった。どちらもGitHub ActionsのApp ID 15368を指定している。

## 必須チェックを今回の対象から外した理由

次の順序をローカルで再現した。GitHubは同じグループに後から入った実行で既存の待機枠を置き換える。グループに入る順序は、イベントやコミットの新しさを保証しない。 [GitHub Actionsの同時実行制御](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)

- 最新head Bの検査中に、旧head Aのイベントや再実行が同じPR番号のグループに入ると、`cancel-in-progress: true` はBの実行を取り消す。
- Aの検査中にBが待機しているところへ、Aの再実行が同じグループに入ると、`cancel-in-progress: false` でもBの待機枠が置き換わる。
- PR本文チェックは `edited` と `synchronize` の両方で動く。headが同じでもイベントごとに本文が違い得る。同じコミットでグループを分けても、古い本文の検査が新しい本文の検査を取り消せる。両方の到着順で確かめた。

上の反例があるため、必須2本には設定を加えなかった。最新headの検査を保護するには、古い実行と最新headの必須チェックが同じ待機枠を使わない設計が必要になる。本文を検査する場合は、同一headでも最新の本文に対応する検査結果がマージ判定に残ることを、編集とpushが前後するケースや古い実行の再実行で示す必要がある。

## 検証と取り込み順

構文は `actionlint` で検査した。YAMLを解析し、変更前後でイベント、チェック名、ジョブ条件と手順が一致することを確かめた。必須2本は `develop` 起点とバイト単位で一致した。ADR索引のキーは、同じPR・同じ検査対象のときだけ共有されることを静的に確かめた。別PR、別workflow、別コミット、push、手動実行、マージキューおよび別のpush run・attemptを照合した。

既存の履歴では、ADR索引は [PR](https://github.com/Unson-LLC/brainbase/actions/runs/46853779235) と [push](https://github.com/Unson-LLC/brainbase/actions/runs/46851537081) が成功している。必須チェックは [PR本文](https://github.com/Unson-LLC/brainbase/actions/runs/46853779197)、VibePro契約は [PR](https://github.com/Unson-LLC/brainbase/actions/runs/46853779214) と [push](https://github.com/Unson-LLC/brainbase/actions/runs/46851536841) の成功を確認した。VibePro契約の手動実行と候補3本の `merge_group` は検索結果が0件だった。履歴は既存の起動を示すもので、今回の競合時の動作はローカルモデルによる検証である。

レビューとCI確認は `develop` 向けDraft PRで行う。承認後は `develop` へ先に取り込み、`main` には通常の昇格で届ける。昇格前に `main` の必須チェックとグループ名の競合を再確認する。
