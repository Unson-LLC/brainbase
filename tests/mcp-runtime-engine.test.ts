import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  createLocalMcpServer,
  createMcpRuntimeToolProfileRegistry,
  runLocalMcpServer,
  type LocalMcpRuntimeOptions,
  type LocalMcpRuntimeTool
} from '../src/mcp-runtime.js';

const getOntology: LocalMcpRuntimeTool = {
  definition: {
    name: 'get_ontology',
    description: 'Return the host supplied ontology snapshot.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  handler: async () => ({
    content: [{ type: 'text', text: JSON.stringify({ ontologyVersion: '2.0.0', entities: [] }) }]
  })
};

const echo: LocalMcpRuntimeTool = {
  definition: {
    name: 'echo',
    inputSchema: {
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
      additionalProperties: false
    }
  },
  handler: async (arguments_) => ({
    content: [{ type: 'text', text: String(arguments_.value) }]
  })
};

async function withRuntime(
  options: Partial<LocalMcpRuntimeOptions>,
  exercise: (client: Client) => Promise<void>,
) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'profile-test', version: '1.0.0' });
  const runtime = await runLocalMcpServer({
    name: 'brainbase-local-runtime',
    version: '1.0.0',
    tools: [getOntology],
    ...options,
    transport: serverTransport,
  });
  try {
    await client.connect(clientTransport);
    await exercise(client);
  } finally {
    await client.close();
    await runtime.close();
  }
}

describe('local MCP runtime engine', () => {
  it('supports SDK initialize, tools/list, tools/call, and ping over an injected transport', async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'local-runtime-contract-test', version: '1.0.0' });
    const listed: string[][] = [];
    const runtime = await runLocalMcpServer({
      name: 'brainbase-local-runtime',
      version: '1.0.0',
      tools: [getOntology, echo],
      onListTools: (tools) => listed.push(tools.map((tool) => tool.name)),
      transport: serverTransport
    });

    await client.connect(clientTransport);
    try {
      await expect(client.ping()).resolves.toBeDefined();
      await expect(client.listTools()).resolves.toMatchObject({
        tools: [
          { name: 'get_ontology' },
          { name: 'echo' }
        ]
      });
      expect(listed).toEqual([['get_ontology', 'echo']]);
      await expect(client.callTool({ name: 'get_ontology', arguments: {} })).resolves.toMatchObject({
        content: [{ type: 'text' }]
      });
      await expect(client.callTool({ name: 'echo', arguments: { value: 'contract-ok' } })).resolves.toMatchObject({
        content: [{ type: 'text', text: 'contract-ok' }]
      });
    } finally {
      await client.close();
      await runtime.close();
      await runtime.close();
    }
  });

  it('returns an MCP tool error for an unregistered tool without invoking a host callback', async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'local-runtime-negative-test', version: '1.0.0' });
    const server = createLocalMcpServer({
      name: 'brainbase-local-runtime',
      version: '1.0.0',
      tools: [getOntology]
    });

    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      await expect(client.callTool({ name: 'foreign_scope_tool', arguments: {} })).resolves.toMatchObject({
        isError: true,
        content: [{ type: 'text', text: 'Unknown tool: foreign_scope_tool' }]
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('delegates an unadvertised tool call to the host-owned fallback', async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'local-runtime-unknown-hook-test', version: '1.0.0' });
    const calls: Array<{ name: string; arguments_: Record<string, unknown> }> = [];
    const server = createLocalMcpServer({
      name: 'brainbase-local-runtime',
      version: '1.0.0',
      tools: [getOntology],
      onUnknownTool: async (name, arguments_) => {
        calls.push({ name, arguments_ });
        return { content: [{ type: 'text', text: 'host handled' }], isError: true };
      }
    });

    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      await expect(client.callTool({ name: 'retired_tool', arguments: { scope: 'foreign' } })).resolves.toMatchObject({
        isError: true,
        content: [{ type: 'text', text: 'host handled' }]
      });
      expect(calls).toEqual([{ name: 'retired_tool', arguments_: { scope: 'foreign' } }]);
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe('independent MCP runtime tool profiles', () => {
  it('isolates registered profiles from each other and from the default catalog', async () => {
    const registry = createMcpRuntimeToolProfileRegistry([
      { id: 'example_writer', resolveTools: () => [echo] },
      { id: 'example_reader', resolveTools: () => [getOntology] },
    ]);
    expect(registry.has('example_writer')).toBe(true);
    expect(registry.has('unregistered')).toBe(false);
    expect(() => registry.select('unregistered', () => ({}))).toThrow(
      expect.objectContaining({ code: 'invalid_tool_profile' }),
    );

    for (const options of [
      {},
      { toolProfile: registry.select('example_reader', () => ({ subject: 'reader' })) },
    ]) {
      await withRuntime(options, async (client) => {
        await expect(client.listTools()).resolves.toEqual({ tools: [getOntology.definition] });
        await expect(client.callTool({ name: 'echo' })).resolves.toEqual({
          isError: true,
          content: [{ type: 'text', text: 'Unknown tool: echo' }],
        });
      });
    }

    const onUnknownTool = vi.fn(() => ({ content: [] }));
    await withRuntime({
      toolProfile: registry.select('example_writer', () => ({ subject: 'writer' })),
      onUnknownTool,
    }, async (client) => {
      await expect(client.listTools()).resolves.toEqual({ tools: [echo.definition] });
      await expect(client.callTool({ name: 'get_ontology' })).resolves.toEqual({
        isError: true,
        content: [{ type: 'text', text: 'Unknown tool: get_ontology' }],
      });
      expect(onUnknownTool).not.toHaveBeenCalled();
    });
  });

  it('requires verified context before listing tools or resolving a call', async () => {
    const resolveTools = vi.fn(() => [echo]);
    const registry = createMcpRuntimeToolProfileRegistry([{ id: 'example_writer', resolveTools }]);
    const toolProfile = registry.select('example_writer', async () => undefined);
    await withRuntime({ toolProfile }, async (client) => {
      await expect(client.listTools()).rejects.toThrow('Verified MCP tool profile context is required');
      await expect(client.callTool({
        name: 'echo',
        arguments: { value: 'unauthorized', verified: true },
      })).rejects.toThrow('Verified MCP tool profile context is required');
      expect(resolveTools).not.toHaveBeenCalled();
    });
  });

  it('rechecks the same context and visibility rules for list and call', async () => {
    let canEcho = true;
    let visible = true;
    const handler = vi.fn(echo.handler);
    const resolveTools = vi.fn(({ canEcho }: { canEcho: boolean }) =>
      canEcho ? [{ definition: echo.definition, handler }] : []);
    const registry = createMcpRuntimeToolProfileRegistry([{ id: 'example_writer', resolveTools }]);
    const toolProfile = registry.select('example_writer', () => ({ canEcho }));
    const isToolVisible = vi.fn(async () => visible);
    await withRuntime({ toolProfile, isToolVisible }, async (client) => {
      await expect(client.listTools()).resolves.toEqual({ tools: [echo.definition] });
      await expect(client.callTool({ name: 'echo', arguments: { value: 'allowed' } })).resolves.toEqual({
        content: [{ type: 'text', text: 'allowed' }],
      });
      for (const grant of [{ canEcho: true, visible: false }, { canEcho: false, visible: true }]) {
        ({ canEcho, visible } = grant);
        await expect(client.listTools()).resolves.toEqual({ tools: [] });
        await expect(client.callTool({ name: 'echo' })).resolves.toEqual({
          isError: true,
          content: [{ type: 'text', text: 'Unknown tool: echo' }],
        });
      }
      expect(handler).toHaveBeenCalledTimes(1);
      expect(resolveTools.mock.calls.map(([context]) => context.canEcho)).toEqual([
        true, true, true, true, false, false,
      ]);
      expect(isToolVisible).toHaveBeenCalledTimes(4);
    });
  });
});
