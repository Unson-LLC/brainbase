# CIのLinuxジョブを共通の目印で自前ランナー全体に載せる

## Problem Frame

2026-11-13、organization の verify-skill の5秒の job が共有実行機の待ち行列（46件）の後ろに並び、status が付くまで10分以上かかった。Linux の job は `[self-hosted, Linux, X64, wsl-linux, shared-runner]` で共有実行機の1台だけを指しているため、小型機（Windows 端末2台の WSL、各2ランナー）を足しても拾われない。

## Constraints

- 佐藤さんの方針（UNS-6281）では、自前の Linux ジョブの実行先を共通ラベルで固定する。
- 目印は workflow で使う前にランナー側へ付ける。2026-11-13 に共有実行機の Linux ランナー12本（`shared-runner-wsl-linux`〜`-12`）へ `unson-ci-linux` を付けた。`shared-runner-wsl-automerge` には付けない。
- npm 公開の publish job と verify-skill は GitHub-hosted のまま。

## Acceptance Criteria

- AC-1: Linux の自前 job の `runs-on` を `[self-hosted, Linux, X64, unson-ci-linux]` に固定する。
- AC-2: 運用手引きが `unson-ci-linux` の意味と「目印は先にランナーへ付ける」順序を書く。
- AC-3: `tests/github-actions-runner-policy.test.ts` と `tests/npm-release-workflow.test.ts` が通り、この PR の CI が共有実行機上で通る。
