# Graph API integration

The public MCP runtime can serve the Graph index over an SDK transport. Use
`createGraphMcpServer` from `@unson/brainbase-mcp/server` to register core
entity and extension tools. Pass `retrieval` with Graph API credentials and
project scope to enable semantic `search`. The standard personal MCP
entry point continues to use the local Personal OS.

## Graph index and authorization

Construct a `GraphAPISource` with the Graph API URL, a token provider and the
project scope. Pass the source to `createMcpEntityIndex`. Create distinct
source and index instances for authorization scopes that can see different
records. Select them from verified host context, including tenant and
effective project grants, before creating the request MCP server.

Discovery and extension type metadata do not load the index. The first
entity lookup loads a complete snapshot and concurrent reads share that
load. A failed load returns an MCP tool error and the next call can retry.
Snapshots expire after 60 seconds by default. Call `invalidate()` after a
write that changes the scope's Graph projection.

## Streamable HTTP

Pass `authenticate` and a request `createServer` factory to
`startMcpHttpServer`. The factory receives authenticated context and can
supply scoped dependencies and host-owned tools to `createGraphMcpServer`.
The listener defaults to localhost and creates a fresh MCP server per
request. To mount the dedicated Slack bot entry point at `/mcp/slack-bot-asker`,
supply `handleHostRoute` and enforce the bot's authentication and tool grants in
that handler. Return `true` after sending the dedicated route's response.
The host owns the deployed route, credentials and authorization policy.
The same hook can call `handleHealthVersionRequest` after authorizing access
to `/health/version`.

## Verification

Run `npm run build` and `npx tsc -p tsconfig.json --noEmit`. Run
`npx vitest run tests/` for the test suite or `node scripts/run-tests.mjs`
to run it with two workers.

To benchmark the retrieval engine against saved data, build the package
and run `node --experimental-strip-types scripts/benchmark-graph-retrieval.ts --artifact-dir <directory>`
on Node 22. The directory supplies `corpus.json`, `questions.json` and
`plans.json`. The benchmark writes `implementation-results.json` and
`report.md`. The local E5 embedding model requires the optional embedding
dependency and its model files.
