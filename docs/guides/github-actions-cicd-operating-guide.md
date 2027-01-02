# GitHub Actions運用ガイド

## CIの責務

変更対象に応じて、必要な検証だけを実行する。

| 変更・操作 | 実行する検証 | 副作用 |
| --- | --- | --- |
| パッケージ関連のPull Request（`develop`または`main`向け） | Node 22の`npm test -- --maxWorkers=6 --testTimeout=30000 --hookTimeout=30000`（Vitestの完全収集）とbuild、Node 20の代表統合スイート | deployなし |
| パッケージ関連のPull Requestの正式release検証 | GitHub-hosted runner（`ubuntu-latest`）のNode 22で、immutableなPR headと実在するPR branch remoteを対象に`npm run release:validate -- --skip-tests`（build、production依存監査、pack、consumer smoke。完全テストは同一PRの`build-and-test (22, complete)`が実行し、本番公開の`npm-publish.yml`は`--skip-tests`を使わず完全テストを実行）を実行 | npm公開・deployなし。proofとtarballを短期artifactとして保存 |
| ドキュメント関連のPull Request | `docs:check`、公開契約テスト、VitePress build、built HTML smoke | deployなし |
| `develop`への公開サイト入力のpush | 上記ドキュメント検証のみ（deployなし） | なし |
| `main`への公開サイト入力のpush | 上記ドキュメント検証、Cloudflare Pages deploy、`docs:verify-public`による公開後readback | 公開サイトのみ |
| npm公開 | `main`へのpushまたは手動dispatch。immutable commitのrelease validation、registry既存versionのskip、artifact/proofの受け渡し、GitHub-hosted runnerでのprovenance付きpublish（publishジョブだけが`id-token: write`を持つ）、GitHub Release確認 | npm公開権限はrelease workflowだけが使用 |
| public-message promotion | 候補の契約検証とドキュメント検証を済ませたreview PRの作成 | 自動merge・自動deployなし |

`docs-cloudflare-pages.yml`のpush deploy入力は、`docs/manual/**`、`docs/.vitepress/**`、`docs/publication/public-message.json`、`docs/publication/organization-teaser.json`、`package.json`、`package-lock.json`、同workflow自身に限定する。CIガイドやStoryなど内部文書だけの変更ではdeployしない。

`.vibepro/**`だけのPull Requestは、Story metadataやローカル証跡としてpackage/docs CIの対象外とする。`.vibepro`の設定がCI実行、package、docs、publicationの生成へ作用する変更を追加する場合は、この免除を使わず対象workflowの入力へ追加し、安全側で検証する。

`npm ci`はlifecycleの`prepare`でbuildを起動するため、各workflowは`npm ci --ignore-scripts`を使い、必要なbuildを明示的に一度だけ実行する。docs workflowはpackage build/testを担当せず、ドキュメント契約に集中する。

失敗またはキャンセル時は、各workflowの`GITHUB_STEP_SUMMARY`に保護していた要件、再現コマンド、期待結果、未確認の状態を記録する。package CIはpackage検証、docs CIは公開readback、npm publishはartifact・registry・Releaseのreadback、promotionはreview PRの状態を確認対象とする。公開やnpm publishの再実行は、この未確認状態を確認してから判断する。

## イベントトリガー実行

| ジョブ名 | 目的 | ワークフロー | ランナー |
| --- | --- | --- | --- |
| PR headの正式release検証（`formal-release-validate-linux`） | pull requestのimmutableなheadでbuild、完全テスト、production依存監査、pack、consumer smokeを実行し、proofとtarballを短期保存する | `.github/workflows/test.yml`（`pull_request`） | `ubuntu-latest` |
| 検証記録のstatus（`Post verify-skill status`） | `develop`あてのpull requestの本文とコメントから、書き込み権限のある投稿者の`RUNNER_VERIFY`行を読み、現在のheadに`verify-skill`のcommit statusを付ける | `.github/workflows/verify-skill.yml`（`pull_request`・`issue_comment`） | `ubuntu-latest` |

## 手動実行

| ジョブ名 | 目的 | ワークフロー | ランナー |
| --- | --- | --- | --- |
| Cloudflare Worker secret同期 | 対象account IDを固定確認し、`brainbase-tenant-runtime`の`BRAINBASE_SERVICE_JWT`を1件だけ更新する | `.github/workflows/docs-cloudflare-pages.yml` | `ubuntu-latest` |

## ランナー

すべてのjobをGitHub-hosted runnerで実行する。待ち時間を減らし、環境をそろえるためである。

```yaml
runs-on: ubuntu-latest
```

npm provenance（sigstoreの来歴署名）を付けて公開する`npm-publish.yml`のpublish jobも、npmがGitHub-hosted runnerからしか受け付けないため同じである。`formal-release-validate-linux`は`contents: read`だけを持ち、Secrets・OIDC・npm公開・deploy権限を持たない。publish jobはpull requestのheadを読まず、`main`とvalidate jobが作ったartifactだけを使う。

マージ用のwrapperは`develop`あてのpull requestに`verify-skill`のcommit statusを求め、このjobがそのstatusを付ける。コメントのときは既定ブランチのスクリプトだけを実行する。`pull_request`では、headがこのリポジトリ自身のときだけ動く。`develop`以外あてのpull requestにはstatusを付けない。判定は`.github/scripts/verify_skill_status.py`で、記録の形式と信頼の条件は社内のrunner-mergeの手順と同じにする。

`test.yml`のテストは`--maxWorkers`と`--testTimeout=30000 --hookTimeout=30000`で並列数と上限時間を固定する。`scripts/npm-release.mjs`も並列数を固定する。

`actions/setup-node`の`cache: npm`を使わない。`package.json`に`packageManager`を置くとsetup-nodeが自動でcacheするため、置かない。

`pull_request`で動くjobは、headがこのリポジトリ自身のときだけ実行する。

```yaml
if: ${{ github.event.pull_request.head.repo.full_name == github.repository }}
```

`docs-cloudflare-pages.yml`は同一jobで`push`と`workflow_dispatch`も扱う。そのjobの条件は次のとおり。

```yaml
if: ${{ github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository }}
```

`author_association`が`MEMBER`または`OWNER`であることだけを許可条件にしない。その条件を`head`リポジトリ一致とORで結ぶと、メンバーがforkから開いたpull requestもrunnerへ入る。ANDだけにすると、`author_association`が`NONE`の同一リポジトリ自動化（public-message promotionが開くreview PRなど）が止まる。forkを止める条件は、headリポジトリが`github.repository`と一致することに固定する。

`pull_request_target`でpull requestのheadをcheckoutしない。`npm-publish.yml`は、`main`への`push`と`workflow_dispatch`のときだけ動く。npmは`pull_request_target`から来たTrusted Publishingのトークンを拒否するので、このイベントでは起動しない。checkoutは`main`と、pushされたcommitまたは`origin/main`の祖先である。version bumpが無い場合、またはnpm registryに同じ`gitHead`のversionが既にある場合は公開をskipする（`main`を既公開commitへ戻したときの再実行も失敗しない）。npmへの公開はpublish jobのnpm Trusted Publishing（OIDC）だけで認証し、npm tokenのsecretを使わない。validate jobは`id-token: write`も公開用secretも持たない。integrate branchは`develop`、production branchは`main`であり、npm公開と公開サイトdeployは`main`への昇格後だけ行う。

`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`、`BRAINBASE_SERVICE_JWT`はjobのenvに置かない。対象確認、Worker secret同期、deploy前確認の各stepのenvだけが、そのstepが使うsecretを読む。Cloudflare Pages deployのwrangler-actionは`with`で`secrets.*`を直接参照する。

すべての`actions/checkout`は`persist-credentials: false`である。`public-message-promotion.yml`のreview branch pushは、そのコマンドだけで`GH_TOKEN`を`http.extraheader`に渡す。checkoutには資格情報を残さない。

各`uses`は、公式リポジトリのタグと一致する40文字のcommit SHAに固定し、行末にそのタグのコメントを付ける。

`pull_request`のworkflow定義は、対象PRの内容が使われる。forkが`if`を消したworkflowを送った場合、GitHubが外部コラボレーターのworkflow承認を維持していることが残りの境界になる。

### マージキューのグループ

`test.yml`、`vibepro-producer-contract.yml`、`adr-index.yml`、`pr-brainbase-line.yml`は、`develop`あての`merge_group`（`checks_requested`）でも動く。マージキューはまだ有効にしていない。`merge_group`には`pull_request`のオブジェクトが無いので、headリポジトリの一致では止められない。そこで各workflowの`merge-group-guard` jobが、ほかのjobより先にグループを確かめる。ガードは`merge_group.base_sha`から`scripts/merge-group-guard.mjs`と`scripts/check-pr-brainbase-line.mjs`だけを取り出し、グループのheadを取り出さない。`scripts/merge-group-guard.mjs`は次のどれかを確かめられなければ失敗する。

- baseが`develop`で、headのrefがキューのrefであること
- GraphQLのマージキューに、グループのhead commitを持つエントリがあること
- そのエントリと、その前のエントリがすべてこのリポジトリのheadであること
- `pr-brainbase-line.yml`では、全エントリの本文にBrainbaseの行があること

必須のjobは、グループでは最初のstepで`needs.merge-group-guard.result`が`success`であることを確かめ、そうでなければ失敗する。skipにすると必須のチェックが成功扱いになるので、skipにしない。グループのworkflow定義もグループの内容から使われるので、ガードは補助の防御である。キューへ載せられるのが書き込み権限を持つ人だけであることと、runner-mergeがfork headをマージしないことが、残りの境界になる。

## 必要なSecrets

- `CLOUDFLARE_ACCOUNT_ID`: 対象CloudflareアカウントID
- `CLOUDFLARE_API_TOKEN`: Worker secretを更新できる限定API token
- `BRAINBASE_SERVICE_JWT`: `brainbase-tenant-runtime`へ同期するservice token

`workflow_dispatch`の`expected_account_id`が`CLOUDFLARE_ACCOUNT_ID`と一致しない場合は、書き込み前に失敗する。
