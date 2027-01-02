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
| Cloudflare Worker secret同期 | 対象account IDを固定確認し、`brainbase-tenant-runtime`の`BRAINBASE_SERVICE_JWT`を1件だけ更新する | `.github/workflows/docs-cloudflare-pages.yml` | `[self-hosted, Linux, X64, unson-ci-linux]` |

## ランナー

CIの通常jobは、組織のself-hosted runnerである次のラベルだけで実行する。

```yaml
runs-on: [self-hosted, Linux, X64, unson-ci-linux]
```

`unson-ci-linux`は「CIの標準環境（Ubuntu 24.04、x64のNode 22、python3、PostgreSQL 16、共有の`~/.npm`）を入れ終えたLinuxランナー」を表す組織共通の目印で、特定の機械を指さない。EVO-X2のWSLのLinuxランナー12本に付いており、ほかの機械（Beelinkなど）は環境を確かめてから同じ目印を付けて加える。workflowで新しい目印を使う前に、必ずランナー側へ先に付ける。付いたランナーが1本もないと、jobは待ちのまま止まる。自前のランナーが止まったときや詰まったときは、対象ラベルのランナーの稼働状況と待ち行列を確認する。

GitHub-hosted runner（`runs-on: ubuntu-latest`）を使う例外は次のとおり。`pr-brainbase-line.yml`の`check-pr-brainbase-line`と`docs-cloudflare-pages.yml`の`validate-and-publish`は、`CI_RUNNER_BACKUP`が`on`のときだけ`ubuntu-latest`を使う。npm provenance（sigstoreの来歴署名）を付けて公開する`npm-publish.yml`のpublish jobは、`runs-on: ubuntu-latest`で実行する。npmはprovenanceをGitHub-hosted runnerからしか受け付けず、self-hosted runnerでは`npm publish --provenance`が`E422 Unsupported GitHub Actions runner environment: "self-hosted"`で拒否される（2026-10-15、0.41.5のrun 38713407935）。`test.yml`（`build-and-test`と`formal-release-validate-linux`）は、公開リポジトリで自前ランナー依存を持たないため`runs-on: ubuntu-latest`で実行する（自前ランナー枠の圧迫とキュー待ちを回避）。`formal-release-validate-linux`は`contents: read`だけを持ち、Secrets・OIDC・npm公開・deploy権限を持たない。publish jobはpull requestのheadを読まず、`main`とvalidate jobが作ったartifactだけを使う。

`verify-skill.yml`もGitHub-hosted runnerで実行する。マージ用のwrapperは`develop`あてのpull requestに`verify-skill`のcommit statusを求め、このjobがそのstatusを付ける。PRコメントは誰でも書けるので、`issue_comment`で動くこのjobを組織のmachineに載せない。コメントのときは既定ブランチのスクリプトだけを実行する。`pull_request`では、headがこのリポジトリ自身のときだけ動く。`develop`以外あてのpull requestにはstatusを付けない。判定は`.github/scripts/verify_skill_status.py`で、記録の形式と信頼の条件は社内のrunner-mergeの手順と同じにする。

EVO-X2は1台の機械に複数のrunnerを載せている。Vitestは既定で機械のコア数に合わせて並列数を決めるため、複数のjobが同時に動くと機械が飽和し、変更と無関係なテストが5秒の上限で落ちる（2026-10-15、PR #786で3回続けて発生）。`test.yml`のテストは`--maxWorkers=6 --testTimeout=30000 --hookTimeout=30000`で並列数と上限時間を固定し、Vitestの`pool: 'threads'`、`/dev/shm`上の`TMPDIR`、LPT順スケジューリング、statelessテストでのモジュール再利用、およびビルド済みテストでの重複`npm run build`省略と組み合わせて高速かつ安定に実行する。手元で全テストを3本同時に走らせると、既定では各9〜10件が時間切れになり、4に固定すると全件合格した。`formal-release-validate-linux`が動かす`scripts/npm-release.mjs`も同じ値を使う。

self-hosted runnerのjobは`actions/setup-node`の`cache: npm`を使わない。EVO-X2の15本のrunnerは同じユーザーの`~/.npm`を共有するため、Actions cacheへ保存されるのは全リポジトリが取得したpackageの総量になる。GitHub-hosted runnerのときは74MBだったcacheが、移行後は422MB・660MB・902MB・1087MBと増え、復元に約10分かかって認証が切れ、後処理の保存でjobが20分の上限を超えた（2026-10-15、PR #791で2回）。`~/.npm`はEVO-X2に残るので、Actions cacheを経由しなくても再取得は少ない。`package.json`に`packageManager`を置くとsetup-nodeが自動でcacheするため、置かない。

このリポジトリは公開されている。forkのpull requestをself-hosted runnerで実行すると、未信頼のworkflowとコードが組織のマシンに載る。`pull_request`で動くjobは、headがこのリポジトリ自身のときだけ実行する。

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

`pull_request`のworkflow定義は、対象PRの内容が使われる。forkが`if`を消したworkflowを送った場合、GitHubが外部コラボレーターのworkflow承認を維持していることが残りの境界になる。承認後も、このリポジトリの既定workflowはfork headをself-hostedで実行しない。

### マージキューのグループ

`test.yml`、`vibepro-producer-contract.yml`、`adr-index.yml`、`pr-brainbase-line.yml`は、`develop`あての`merge_group`（`checks_requested`）でも動く。マージキューはまだ有効にしていない。`merge_group`には`pull_request`のオブジェクトが無いので、headリポジトリの一致では止められない。そこで各workflowの`merge-group-guard` jobが、ほかのjobより先にグループを確かめる。

```yaml
runs-on: [self-hosted, Linux, X64, unson-ci-light]
```

ガードは組織のDefaultグループにある軽量ランナー（`unson-ci-light`）で動く。このグループはすでにこのリポジトリに開いている。ガードは`merge_group.base_sha`から`scripts/merge-group-guard.mjs`と`scripts/check-pr-brainbase-line.mjs`だけを取り出し、グループのheadを取り出さない。`scripts/merge-group-guard.mjs`は次のどれかを確かめられなければ失敗する。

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
