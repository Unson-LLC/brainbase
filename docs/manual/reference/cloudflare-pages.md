# Cloudflare Pagesと公開経路

このマニュアルはVitePressで生成し、Cloudflare Pagesへ公開します。Cloudflare Pagesは配信先であり、Brainbaseの概念や正本ではありません。

## 自動公開

`.github/workflows/docs-cloudflare-pages.yml`は次の処理を行います。

### Pull request

1. `npm ci`
2. TypeScript build
3. public-message同期確認
4. 公開docsの契約確認
5. VitePress build
6. build済みHTMLのsmoke test
7. 関連unit test

pull requestからはdeployしません。

### developへmerge後

上記の検証のみを行います。Cloudflare Pagesへはdeployしません。

### mainへ昇格後

上記の検証に加えて、`docs/.vitepress/dist`をCloudflare Pages project `brainbase`へdeployします（`main`へのpush、または手動dispatchで`main`をbuildしてdeployを有効化）。その後、公開URLをreadbackし、次を確認します。

- 「自分の判断力を、ひとり分で終わらせない。」が表示される
- システム構成ページと構成図が取得できる
- オントロジーページと概念図が取得できる
- 状態ページとMCP referenceが取得できる
- 配信HTMLにmerge commitの短縮SHAが含まれる

`main`へのpushのうち、npmのバージョン上げだけのpushではCloudflare Pagesへdeployしません。バージョン上げだけのpushとは、push前後の差分が次に収まり、バージョンが上がっているpushを指します。

- `package.json`と`package-lock.json`のバージョンの値
- `docs/manual/guide/status.md`と`docs/manual/reference/version-history.md`のうち、新旧2つのバージョンの節

判定は次の順に行い、後の規則が前の規則を覆すことはありません。

1. push前後の両方のcommitで、`package.json`の`version`、`package-lock.json`の`version`と`packages[""].version`が一致しなければ、判定のstepを失敗させてdeployしません。変更ファイルの一覧ではなく、両端のファイルの中身を照合します。
2. 前のcommitがない、祖先でない、チェックアウトがpushされたcommitと違うなど、比べられないpushは判定のstepを失敗させてdeployしません。
3. バージョン上げだけのpushはdeployしません。公開サイトは読まず、push前後の差分だけで決めます。
4. それ以外のpushと、deployを有効にした手動実行は、配備の候補になります。候補は書き込む直前に公開サイトの`Build <SHA>`を読み、それがこのbuildか、その祖先のときだけ書き込みます。公開サイトがより新しいcommitを表示していれば書き込みません。公開サイトのSHAを読めない、または関係づけられないときは、そのstepを失敗させます。

本番Pagesに書き込みうるrunは、起動したrefにかかわらず1つの順番待ちの列（`concurrency.queue: max`、`cancel-in-progress: false`）に入ります。対象は`main`へのpushと、deployを有効にした手動実行です。後のバージョン上げだけのpushが、まだdeployしていない前のdocs更新のrunを取り消さないためです。

列の順番は信用しません。候補は書き込む前に、このworkflowのrunとjobの記録をGitHub APIで読みます。前の書き込みが、同じrunの同じattemptの公開後の読み戻しで確かめられていなければ書き込みません。記録を読めないとき、一覧が欠けているとき、確かめた書き込みが1つもないときも書き込みません。このとき手動実行も書き込まず、未確定の記録を閉じる手順はまだ決まっていません。管理者がrunを削除すると、その記録は読めないので、この確認では見つけられません。

書き込む前には、候補のSHAを名前に含むstepを記録し、GitHubがそれを保存したことを読み戻してから書き込みます。buildの識別子は、チェックアウトした実際のcommitの40桁のSHAと取得元のブランチで、buildの表示、build後の確認、公開後の読み戻しに同じ値を使います。手動実行は実行時の`main`をbuildします。バージョン上げだけのpushでもドキュメント検証は全件行います。そのバージョンを公開するときは、手動dispatchで`main`をbuildしてdeployを有効にします。判定は`scripts/docs-deploy-decision.mjs`と`scripts/docs-pages-ledger.mjs`が行います。

Cloudflare Pages project `brainbase`のproduction branchは`main`でなければなりません。workflowはdeploy前にCloudflare APIで`production_branch`を読み、`main`でなければdeployせずに止まります。`develop`のままだと`main`からのdeployはpreview（`main.brainbase.pages.dev`）になり、`https://brainbase.pages.dev`は更新されません。

## GitHub Secrets

repositoryまたはorganizationへ次のActions secretが必要です。

```text
CLOUDFLARE_ACCOUNT_ID
CLOUDFLARE_API_TOKEN
```

API tokenには対象accountのCloudflare Pages Edit権限だけを与えます。secretがない状態をdeploy成功として扱いません。

## ローカルbuild

```bash
npm ci
npm run docs:check
npm run docs:build
npm run docs:smoke
```

出力先は次です。

```text
docs/.vitepress/dist
```

## 手動deploy

自動workflowの障害調査に限り、現在の認証状態とprojectを確認します。

```bash
npx --yes wrangler@latest whoami
npx --yes wrangler@latest pages project list
```

検証済みのbuildだけを公開します。

```bash
npx --yes wrangler@latest pages deploy docs/.vitepress/dist \
  --project-name brainbase \
  --branch main \
  --commit-dirty=true
```

手動deployは恒常運用へ戻しません。原因を修正し、同じcommitをCI経路で再deployします。

## Build SHA

VitePress configは、build時の`CF_PAGES_COMMIT_SHA`または`GITHUB_SHA`を各ページ下部へ表示します。

```text
Build <12文字のSHA> · <branch>
```

「GitHubは新しいが公開siteは古い」という状態を、画面だけで検出できます。

## Brainbase Graphから公開説明を昇格する

Graphを直接Webへ表示しません。

```text
GraphのPhilosophy / Decision
  -> entity id / version / snapshot hash
  -> 人間が公開copyを承認
  -> candidate JSON
  -> dry-run plan
  -> GitHub PR
  -> CI
  -> merge
  -> Cloudflare Pages
  -> readback
```

candidate schemaは`contracts/public-message-candidate.schema.json`です。

ローカルで確認する場合:

```bash
npm run docs:promotion:plan -- --candidate /path/to/candidate.json
npm run docs:promotion:apply -- --candidate /path/to/candidate.json
npm run docs:check
```

自動PRを作る場合は`.github/workflows/public-message-promotion.yml`を使います。

workflow input:

- `candidate_id`
- candidate JSONをbase64化した`candidate_json_base64`

外部runtimeからは`repository_dispatch` type `brainbase-public-message-candidate`も使用できます。

このworkflowは検証・生成・test・PR作成までを行います。直接mergeまたはdeployしません。最終的な公開判断はPR reviewで人間が行います。

## 正本の境界

- Brainbase Graph: Philosophy / Decisionの組織内正本
- `docs/publication/public-message.json`: 公開承認済みのGitHub投影
- README / manual / package description: 生成された用途別view
- Cloudflare Pages: 配信artifact

公開viewの一部だけを手修正すると`npm run docs:check`が失敗します。
