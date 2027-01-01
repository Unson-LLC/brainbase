---
name: brainbase-npm-publish
description: Brainbase OSSの@unson/brainbase-mcpをnpmへ公開、検証、監視、復旧する時に使う。共通公開契約はnpm-package-publish Skillを先に読み、このSkillはBrainbase固有値とOIDC公開境界だけを与える。
---

# Brainbase npm Publish Adapter

## Purpose

`npm-package-publish`へBrainbase OSS固有の公開profileを渡す薄いadapter。共通の安全条件、exact-SHA照合、部分失敗、復旧手順はここへ複製しない。

## When to Use

`@unson/brainbase-mcp`のrelease PR、npm公開workflow、registry/GitHub Release照合、部分失敗の復旧に使う。一般的なnpm公開だけなら共通Skillを使う。

## Required Skill

最初に`npm-package-publish`を読む。見つからない場合は公開操作を始めず、brainbase-unsonの`.claude/skills/npm-package-publish`をSkill配布経路から導入する。

## Release Profile

| Key | Value |
|---|---|
| `repository` | `Unson-LLC/brainbase` |
| `package` | `@unson/brainbase-mcp` |
| `default_branch` | `develop` (GitHub default / integration) |
| `release_branch` | `main` (npm publish and production deploy) |
| `version_source` | `package.json` |
| `release_workflow` | `.github/workflows/npm-publish.yml` |
| `release_plan` | `npm run release:plan -- --before <base-sha> --after <release-sha>` |
| `targeted_checks` | 下記「Brainbase checks」 |
| `fresh_install_check` | 隔離先へ`@unson/brainbase-mcp@<version>`を導入し、`brainbase onboard:start`を実processで実行 |
| `product_convergence` | validation proof、tarball SHA-256/SHA-512、npm provenance、GitHub Release、CLI実行結果 |

## Brainbase Checks

```bash
npm run build
BRAINBASE_RELEASE_EVIDENCE_BASE=<base-sha> npm run test:integration:release-evidence
npx vitest run tests/npm-release.test.ts tests/npm-release-workflow.test.ts
npm pack --dry-run
git diff --check
```

### 交換試験の証拠

版を上げる PR では、版の変更をコミットした後に交換試験を回し、証拠を取り直す。
証拠の JSON を手で書き換えない。版や sha256 だけを直しても CI で落ちる。

```bash
node scripts/consumer-contract/adr003-d1-runtime-harness-swap.mjs --consumer <checkout> --record
node scripts/check-swap-evidence.mjs --base <base-sha>
```

`<checkout>` は、証拠の `consumer_head` の版を取り出し、root と `mcp/brainbase` で `npm ci` したもの（ネイティブ部品が要るので `--ignore-scripts` は付けない）。
版を上げない PR では、中身の照合は N/A になり、取り直しは要らない。

### マージ前の VERIFY

マージ前の検証依頼では、上の Brainbase checks を対象 PR の exact head で実行する。
source 変更を含む、または同じ SHA の全体テスト証拠がない場合は `npm test` も実行する。
公開前証拠の integration test は未公開の候補を対象にできる。

#### registry 未公開確認の適用範囲

`test:integration:release-evidence` は必ず `BRAINBASE_RELEASE_EVIDENCE_BASE=<対象 PR の base SHA>` を付けて実行する。
適用可否はテストが `planRelease` と同じ版比較（base と head の `package.json` version）で決め、registry の状態では決めない。
`release:plan` CLI の「同じ gitHead で公開済みなら release_required=false」という registry 短絡は使わない。

| PR | 判定 | registry 未公開確認 | 記録 |
|---|---|---|---|
| 公開しない PR（base が HEAD と別 commit で HEAD の祖先、かつ版を上げない） | `release_required=false` | 対象外。証拠スクリプトは HEAD で必ず実行し、registry 段の失敗だけを N/A（vitest では skipped）にする | `N/A（release_required=false、公開しない PR）`。PASS に数えない |
| 公開する PR（版を上げる。base が develop でも同じ） | `release_required=true` | 必須。E404 で未公開を証明できなければ FAIL | 成功時のみ PASS |
| base が HEAD と同じ commit、HEAD の祖先でない（bump 済みの ref・先行する ref を含む） | fail closed | 必須 | 成功時のみ PASS |
| base 不明・env なし | fail closed | 必須 | 成功時のみ PASS |
| base / head が読めない | 例外 | テスト失敗 | FAIL |

- clean worktree、production audit、tarball 整合、収集中の HEAD・worktree 変化は、N/A の PR でも必ず検査し、失敗すれば FAIL にする。
  テスト「binds clean worktree, production audit, and tarball integrity to the current HEAD (never skipped)」の PASS をその証拠にする。
- N/A は「実施して通った」ではない。registry 段のテストは skipped と表示され、
  `[release-evidence] registry absence for current HEAD: N/A (not PASS)` 行が出る。この行を証拠に添え、コマンド全体の exit 0 を registry 未公開確認の PASS として記録しない。
- 公開済み版での E404 失敗を env なしの実行結果として PASS 扱いしない。正しい base SHA を付けて再実行する。
- 未公開確認そのもの（`scripts/npm-prepublication-evidence.mjs`）は緩めない。適用範囲だけを上の表で決める。
検証 skill のパスと commit、対象 head、各チェックの結果と証拠を記録する。
RUNNER_VERIFY の PASS はこの段階のチェックがすべて成功した場合だけ記録する。
上の表で N/A になった registry 未公開確認は、成功扱いにも失敗扱いにもせず N/A として残す。
失敗、実行不能、head 不一致は PASS にしない。merge-line の必須条件は変更しない。

`release:validate` の main 到達性、`release:verify` の registry 照合、registry 版の
fresh install は後続段階で確認する。未マージ・未公開であること自体はマージ前 VERIFY の
失敗理由にせず、これらを「未実施（マージ後・公開後）」と記録する。
マージ前の PASS を公開完了やマージの許可と扱わない。

### マージ後・公開後の read-only 検証

マージ後、release SHA が main から到達可能になった段階で `release:validate` を実行する。
公開後に `release:verify` と Brainbase Convergence を照合する。
trusted-ref を develop や候補 head へ差し替えて main 到達性の条件を回避しない。


```bash
npm run release:validate -- \
  --version <version> \
  --sha <full-release-sha> \
  --trusted-ref upstream/main \
  --proof-file <outside-repo-path>

npm run release:verify -- --version <version> --sha <full-release-sha>
```

## Required Workflow

1. `npm-package-publish`を読み、このprofileの全keyを渡す。
2. マージ前の依頼では「マージ前の VERIFY」だけを current head で実行し、後続段階を別記する。
3. マージ・公開が許可された作業では、PR merge後の`npm-publish.yml`と read-only validation を release SHA へ結び付けて監視する。
4. Brainbase Convergenceを照合し、staging tagを含む部分失敗を残す。

## Publication Boundary

- registry mutationは`npm-publish.yml`の直列化されたupstream GitHub Actions内だけで行う。localの`release:publish`で迂回しない。
- workflowはreview済みrelease commitをdetach checkoutし、credentialなしのvalidate jobで作ったimmutable tarballとproofをpublish jobへ渡す。
- publish jobはGitHub OIDC/provenanceとworkflow serialization markerを要求する。callerが設定したActions風環境変数を認証根拠にしない。
- manual recoveryの`release_ref`も`main`から到達可能なcommitだけを許可する。registryに同じversionと`gitHead`が既にある場合はworkflowがskipする。
- `release:verify`はread-onlyである。dist-tag不一致を修復せず非0で報告する。

## Brainbase Convergence

- npm `version`、`gitHead`、`dist.integrity`をvalidated artifactへ一致させる。
- SemVerから導く正規dist-tagと、公開中だけ使う`release-<sha12>` staging tagを別物として扱う。
- staging tagの削除だけがnpmの権限制約で失敗した場合、package公開は成功済みでもworkflowは部分失敗である。残存tagを明記し、公開全体の成功へ丸めない。
- `refs/tags/v<version>`とGitHub Release targetをrelease SHAへ一致させる。
- fresh installはlocal tarballではなくregistry版を隔離先へ導入し、`brainbase --help`と`brainbase onboard:start --dir <isolated-dir>`を実行する。
- VitePressはpackage publicationの完了条件ではない。README/docsの公開手順が変わった場合は別のdocs build/deploy証拠として報告する。

## Repository Boundary

このrepoは外部向けPersonal Onboarding Kitである。internal server、Graph SSOT、Infisical、組織routineを公開Skillへ持ち込まない。対象checkoutの`AGENTS.md`を優先する。

## Common Rationalizations

- 「workflowがpackageをpublishしたので全て完了」: staging tag、GitHub Release、fresh installを別に確認する。
- 「staging tag削除だけの失敗は無視できる」: package利用可否とworkflow収束状態を分けて報告する。

## Red Flags

- localから`release:publish`を実行してOIDC境界を迂回している。
- validated tarballとnpm `dist.integrity`を照合していない。
- local tarballのCLI実行をregistry版fresh installの証拠にしている。

## Verification

frontmatter、必須section、profile key、共通Skill参照、記載コマンドの存在、`git diff --check`を検証する。実公開時は共通Skillの外部照合とBrainbase Convergenceを両方満たす。
