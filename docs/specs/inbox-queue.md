# 受信箱を待たせている順に出す形（inbox-queue）

`ui/inbox-queue.js` の `createInboxQueueUI` は、[受信箱（段1）](inbox-stage1.md) と同じ port と行を、別の形で出す部品です。ホストが選んだときだけ使います。`createInboxUI` の形・件数・動きは変えません。

## 使い方

```js
import { createInboxQueueUI, createLocalInboxDrafts, countInboxQueue } from '@unson/brainbase-mcp/ui/inbox-queue';

const view = createInboxQueueUI({
  root, document, port, route, onRouteChange, onNavigate, onCount,
  drafts: createLocalInboxDrafts(localStorage, { personId }),
  onUnsent: (left) => { /* 画面を離れて送らなかったものを、移った先で知らせる */ },
});
await view.load();
```

見た目は `ui/inbox.css`（`.bb-inbox.is-queue`）と `ui/brainbase-tokens.css`、`ui/workspace-kit.css` を読み込みます。

| オプション | 既定 | 意味 |
|---|---|---|
| `undoWindowMs` | 8000 | 押してから送るまでの、元に戻せる時間 |
| `resultShownMs` | 6000 | 送れたことを出しておく時間 |
| `hasBottomControl` | `false` | 狭い画面で、ホストが左下などに固定のボタンを置いているとき `true`。元に戻す帯をその上に出す |
| `drafts` | 画面を開いている間だけ | 書きかけと、押したがまだ送っていない記録の置き場 |
| `onUnsent(left)` | なし | `left` は `{ itemId, title, label, state: 'not_sent' \| 'unknown' }` の配列 |

## 行に足す項目

どれも省けます。

| 項目 | 意味 |
|---|---|
| `from` | 誰・何からの依頼か |
| `waitingSince` | 本人の番になった時刻。作った時刻しか分からなければ渡さない。渡したときだけ「待ち3日」と出す |
| `expiresAt` | この時刻を過ぎると行が無くなるときに渡す。この時刻以後までは保留に選べない。過ぎても残る期限は `dueAt` だけを渡す |
| `kindLabel` | 種類の短い名前 |
| `material: true` | 開いたときに `port.readMaterial(itemId)` で材料を読む |
| `note` | 操作の前に読む注意 |
| `actions[].link` | 決めずに元の画面へ移る。`href` があればそこへ、無ければ行の `href` へ |
| `actions[].fields` | 操作の前に埋める欄。`type` は `text`・`radio`・`choice`。`required: false` でなければ、埋めるまで押せない |
| `actions[].confirmLabel`・`pendingLabel` | 確かめるボタンの名前と、送る前の帯の文 |

`port.readMaterial` は `{ status: 'ok', facts?, detail?, note?, actions? }` か `{ status: 'unavailable', reason?, message? }` を返します。`actions` があれば行の `actions` の代わりに使います。

`port.runAction(itemId, actionId, { values, material })` の `material` は、本人が見た材料そのものです。ホストは、見せたものだけを送れます。

## 分け方と件数

- タブは、対応待ち・お知らせ・保留の3つです。`group: 'task'` の行はお知らせに出し、ほかは対応待ちに出します。
- 件数は、対応待ちに並ぶ行の数です。`units` は使いません。左メニューは `countInboxQueue` で同じ数を出します。
- 読めない種類は、名前と理由を出します。件数には `+` を付け、読めた行が0件なら数字を出しません。
- 「対応済」はありません。ほかの形で対応済に隠した行も、決まっていなければ対応待ちに戻ります。
- 対応待ちは、次の順に分けます。分けた中では、待ちの長いものを上に出します。

| 区分 | 入る行 |
|---|---|
| AIが止まっている | `blocking: true` |
| 期限がある | `dueAt` がある。近い順 |
| 急がない | そのほか |

## 材料

行を押すと、一覧に重ねて出します。幅760pxまでは下から、それより広ければ右に出します。Escと「閉じる」で閉じ、同じ行へフォーカスを戻します。

- 材料を読み終えるまで、決めるボタンは出しません。読めなければ理由と「もう一度読む」を出します。元の画面へのリンクは残します。
- 開いている間に行の `revision` が変わったら、閉じて知らせます。

## 送る前なら戻せる

押すと、行を一覧と件数から外し、下の帯に「元に戻す」を出します。`undoWindowMs` が過ぎてから `runAction` を1回呼びます。

| 起きたこと | 動き |
|---|---|
| 元に戻す | 送らない。書いた内容も戻る |
| 別の画面へ移る（`destroy`） | 送らない。件数を戻し、`onUnsent` で知らせ、次に開いたときにも出す |
| タブを閉じる・再読み込みする | ブラウザが確かめる。閉じたら送らず、次に開いたときに出す |
| 通信が切れている | 送らない。行を戻して知らせる |
| 待つ間に行が変わる・無くなる | 送らない。理由を出す |
| 送っている途中で画面が消える | 送れたか確かめられないと、次に開いたときに出す。離れた後に失敗が分かれば、その理由を出す |

`runAction` の結果は、次のように出します。成功と出すのは `ok` のときだけです。どの失敗でも、書いた内容を残します。

| `status` | 意味 |
|---|---|
| `ok` | サーバーが確かめた |
| `unavailable`・`cancelled` | 何も行われていない |
| `conflict` | ほかで決まったか、内容が変わった |
| `partial` | 一部だけ行われた。`message` に内訳を入れる |
| そのほか・例外 | 送れたか確かめられない |

## 書きかけの置き場

`createLocalInboxDrafts` は、ブラウザに人ごとに分けて置き、30日で捨てます。別の端末には引き継ぎません。保存できないブラウザでは、画面を開いている間だけ保ちます。

## 検証

`tests/ui/inbox-queue.test.mjs`
