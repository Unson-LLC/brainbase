import assert from 'node:assert/strict';
import { test } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createLocalMcpServer } from '../src/mcp-runtime.js';
import { taskTools } from '../src/tools/task-tools.js';
import { validateMcpToolSchemaPortability } from '../src/mcp-tool-schema-portability.js';
import { resolveHttpMcpSchemaProfile } from '../src/tools/mcp-schema-compat.js';

async function listToolsFor(clientName: string) {
  const resolution = resolveHttpMcpSchemaProfile({
    headers: {},
    body: { jsonrpc: '2.0', method: 'initialize', params: { clientInfo: { name: clientName } } },
  });
  assert.equal(resolution.ok, true);
  const server = createLocalMcpServer({
    name: 'task-schema-fixture',
    version: '1.0.0',
    schemaProfile: resolution.profile,
    tools: taskTools.map(definition => ({
      definition,
      handler: () => ({ content: [] }),
    })),
  });
  const client = new Client({ name: clientName, version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return (await client.listTools()).tools;
  } finally {
    await client.close();
    await server.close();
  }
}

test('tools/list serves Gemini schemas without changing the standard client surface', async () => {
  const [standard, gemini] = await Promise.all([listToolsFor('codex'), listToolsFor('antigravity')]);
  assert.deepEqual(standard.map(tool => tool.name), gemini.map(tool => tool.name));
  assert.ok(standard.length > 0);
  assert.deepEqual(gemini.flatMap(validateMcpToolSchemaPortability), []);
  assert.notDeepEqual(standard, gemini);
  assert.deepEqual(await listToolsFor('codex'), standard);
});
