# 独立したMCPツールプロファイル

MCPホストは認証済みの利用者に用途ごとのツール一覧を提示できる。独立プロファイルは専用の一覧を持つ。

## ホストからの利用

`@unson/brainbase-mcp/mcp-runtime` の `createMcpRuntimeToolProfileRegistry` に、プロファイルIDと `resolveTools` を登録する。レジストリはホストごとに作成し、同じIDを重複して登録するとエラーを返す。

ホストは認証後に、リクエストで指定されたIDの利用権限を確認する。既存のプロファイルはこれまでの方法で解決する。独立プロファイルには `registry.has(id)` で登録を確認し、未登録のIDにはホストの既存のエラー応答を使う。`registry.select(id, getVerifiedContext)` も未登録のIDを `invalid_tool_profile` で拒否する。

`select` が返す値を、既存の `createLocalMcpServer` または `runLocalMcpServer` の `toolProfile` に渡す。`getVerifiedContext` はホストが認証と認可を確認した文脈を返す。文脈を確認できない場合は `undefined` を返す。ホストは認証情報の検証に、ツールの引数を使用しない。

## ツールの解決と実行

- `toolProfile` を省略した場合は、従来の静的ツール一覧と呼び出し処理を使う。
- `tools/list` と `tools/call` はどちらも選択したプロファイルについて認証済みの文脈を取得する。文脈を取得できない場合は、そのリクエストを拒否する。
- `resolveTools(context)` は、その文脈で許可されたツール定義とハンドラを返す。`isToolVisible` を指定した場合は、一覧と呼び出しの両方で適用する。
- 独立プロファイルで一覧に出ないツールを呼び出すと、未知のツールとして扱う。独立プロファイルでは `onUnknownTool` の代わりにランタイムが未知のツールへの応答を返す。
- 一覧の取得後に権限が変わった場合は、呼び出し時点の権限を適用する。
