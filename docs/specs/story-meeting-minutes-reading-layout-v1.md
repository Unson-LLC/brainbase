# Meeting minutes reading layout v1

共通UIの議事録詳細に、後方互換の任意オプション `readingLayout` を足す。省略したときの表示は従来と同一。共通UIはデータを取得しない。ホストが（非同期でも）用意した値を受け取り、画面に出すだけで、組織固有のAPI・判断レビュー取得・権限の拡張を持たない。

## API

```ts
type ReadingLayout = {
  meetingId: string;            // 画面の会議と一致したときだけ使う
  versionId: string;            // 表示中の版と一致したときだけ使う
  extractedSections?: ExtractedSection[] | null;
  transcript?: { text: string } | null;
};
type ExtractedSection = {
  id: string;
  title: string;
  badge?: string;               // 印。節ごとに出す
  items: { text: string; sourceOffset: number | null }[];
};

createMeetingMinutesUI({ readingLayout })  // ReadingLayout | (ctx) => ReadingLayout | true
ui.setReadingLayout(layout)                // ホストが後から渡す。表示中の詳細だけ描き直す
```

- `readingLayout` が未指定（`undefined`・`null`・`false`）のときは何も変わらない。
- `true` は「ホストが `setReadingLayout` で渡す」意味。関数は `{ meeting, document, version }` を受け取る。
- 議事録文書が1件で、`meetingId`・`versionId` が一致する値があるときだけ有効。複数のとき、値が無い・合わないときは従来の表示。
- 一覧と詳細を1画面にまとめた表（`tablePage`）の詳細には適用しない（インライン・ドロワーの詳細だけ）。
- `hideConfirmationState` と併用できる。確認の印と「この版を確認済みにする」は、このオプションでは足さず、従来の規則のまま。

## 抜き出しの区別

- `extractedSections` が `null`・未指定・配列でない：取得できなかった。抜き出しの欄を出さない。
- `[]`：取得に成功して0件。「抜き出した項目はありません。」を出す。
- 節の `items` が空：その節に「なし」を出す。
- 各節は `題名 n件` と `badge` を本文の前に出す。`id` と `title` が無い節、同じ `id` の2つ目は捨てる。

## sourceOffset の単位

`sourceOffset` は `transcript.text` の **JavaScript の文字列の添字（UTF-16コード単位）**。コードポイントでも書記素でもバイトでもない。絵文字は2単位。整数で、0以上、`text.length` 未満で、空でない行の中を指すときだけ有効。

項目の「発言を見る」で文字起こしタブへ移り、その行を強調して動かす。`null`・範囲外・改行の位置・空行・文字起こし無しは「もとの発言が見つかりません」を出し、別の発言へは移らない。

## 遅れて届く値

`meetingId` と `versionId` が画面と一致しない値は、描かず捨てる。別の会議・別の版を開いた後に届いた値は残らない。

## タブと…メニュー

- 「議事録」「文字起こし」の2タブ。`transcript` を渡したときは、従来の「文字起こし」開閉欄は出さない（`role=tablist`、左右・Home・End キー）。
- 題名の横の「…」に、すでに許されている操作だけを集める：編集・版の履歴・元の記録を開く・保存先の情報・取り下げる。出す条件は従来のボタンと同じ。権限は増やさない。Escape で閉じ、上下キーで動く。
- 「参加 N 名・M 名は未確認」を押すと参加者の一覧が開閉する。参加者の操作は従来のまま。
