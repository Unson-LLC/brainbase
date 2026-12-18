# Changelog

## Unreleased

- Add the `@unson/brainbase-mcp/world-model-resources` export for the world-model resource contract, evaluators, and normalization from #1274.

- Add the local MCP stdio facade with process-group cleanup and a configurable backend launcher. The default backend uses the existing local Brainbase server.
- Add Graph API entity loading with an explicit endpoint and token provider. Role, project and clearance headers are optional.
- Add Graph snapshot retrieval, evidence extraction, entity resolution and opt-in local E5 embeddings.

Run the facade from a built checkout with `node dist/stdio-facade.js`.
A custom launcher can be selected with `BRAINBASE_MCP_BACKEND_LAUNCHER`.
Consumers can provide a matching tool catalog through `createFacadeServer`.

Local E5 embeddings require the optional `@huggingface/transformers` peer.
The adapter loads the pinned model only on the first nonempty embedding call.
