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

`main`へのpushのうち、npmのバージョン上げだけのpushではCloudflare Pagesへdeployしません。バージョン上げだけのpushとは、変わったファイルが`package.json`と`package-lock.json`だけで、変わった値が次の3つだけのpushを指します。

- `package.json`の`version`
- `package-lock.json`の`version`
- `package-lock.json`の`packages[""].version`

3つの値はpushの前後のどちらでも一致し、バージョンは上がっていなければなりません。バージョンの読み方と大小は、npm公開と同じ`scripts/npm-release.mjs`の比較を使います。手引きのリリース節の中の変更、依存、`description`などmanifestのほかの値、混合のpushは、今までどおりdeployの候補になります。

判定は、本番Pagesの列に入る前の`classify`ジョブが、push前後の差分だけで行います。このジョブは公開サイト、runの記録、資格情報を読みません。前のcommitがない、祖先でない、チェックアウトがpushされたcommitと違う、manifestがJSONとして読めない、3つの値が一致しない、バージョンが上がらない、のどれかに当たると、自動のdeployを止めます。止めたことは`Automatic Pages write stopped`ジョブの失敗で示し、検証の結果を示す`validate-and-publish`とは分けます。止めたあとに通常のdocsを公開するときは、確認してから`gh workflow run docs-cloudflare-pages.yml --ref main -f deploy=true`で手動実行します。

書き込みは`deploy-pages`ジョブだけが行い、資格情報もこのジョブの書き込みのstepだけが読みます。`main`へのpushとdeployを有効にした手動実行は、このジョブで1つの列（`concurrency.queue: max`、`cancel-in-progress: false`）に入り、1つずつ書き込みます。バージョン上げだけのpushはこのジョブに入らないので、実行中や待機中の前のrunを取り消さず、押し出しもしません。pull requestとdevelopへのpushは、今までどおり同じrefの古いrunを取り消します。

列は、入った順に進み、pushの順には進みません。そこで書き込む直前に、そのbuildより後の`main`のcommitを1つずつ見ます。Pagesのrunを起動するpathを含むcommitは、差分の全体を`classify`ジョブと同じ規則で判定し、npmのバージョン上げだけでなければ、そのbuildは書き込まずにstepを失敗させます。変更をあとで戻したcommitも、変更として数えます。1回のpushに複数のcommitがあると、gitだけではpushの区切りが分からないので、この確認はcommitごとに判定します。後のrunが書き込んだかは確かめないので、必要なら手動実行で公開します。Pagesのrunを起動しないpathだけの変更は、書き込みを止めません。

buildの識別子は、チェックアウトした実際のcommitの40桁のSHAと取得元のブランチです。手動実行は、選んだrefではなく実行時の`main`をbuildします。検証したbuildは、識別子、run、attemptと一緒にまとめて`deploy-pages`ジョブへ渡します。`deploy-pages`ジョブは、同じrun、同じattempt、同じSHA、同じ内容であることを確かめてから書き込み、公開後に同じSHAを読み戻します。`deploy-pages`ジョブだけを再実行すると、新しいattemptのbuildが無いので止まります。書き直すときは、すべてのジョブを再実行するか、手動実行で検証からやり直します。判定は`scripts/docs-deploy-decision.mjs`と`scripts/docs-build-identity.mjs`が行います。

フッターのbuild SHA、公開後の読み戻し、書き込みの判定は、どれもこの識別子だけを使い、イベントのSHA（`GITHUB_SHA`）は使いません。手動実行や再実行では、イベントのSHAとチェックアウトしたcommitが違うことがあるためです。書き込む直前には、公開サイトのフッターに出ている公開済みのbuildを読み、チェックアウトしたcommitがそのbuildと同じか、その子孫であることを確かめます。古いbuild、分岐したbuild、公開済みのbuildが分からないとき（サイトが読めない、フッターが無いか複数ある、`main`以外のbuild、このcheckoutに無いcommit）は書き込まずに止めます。古いイベントを再実行しても、新しい公開を古いbuildで置き換えません。deployを有効にした手動実行は`main`からだけ受け付け、ほかのref（たとえば`develop`）から始めると`classify`ジョブで止めます。

取消やタイムアウトのあとに、Cloudflareが前の書き込みを遅れて反映するかは確かめていません。変更前の定義で動いた古いrunを再実行すると、古い定義のまま書き込むことがあります。ローカルのWranglerによる直接の配備も残ります。これらを閉じる手順は別に決めます。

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
