import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it, vi } from 'vitest';
import { createGraphMcpServer, createMcpEntityIndex } from '../../src/server.js';
import { CORE_ENTITY_TYPES } from '../../src/entity-indexer.js';
import type { EntitySource } from '../../src/sources/entity-source.js';

it('publishes core and extension tools before loading the Graph index', async () => {
  const empty = async () => [];
  const initialize = vi.fn(async () => {});
  const source: EntitySource = {
    initialize, getProjects: empty, getPeople: empty, getOrganizations: empty, getBrands: empty,
    getRACIs: empty, getApps: empty, getCustomers: empty, getPartners: empty,
    getDecisions: empty, getGlossaryTerms: empty, getExtensionTypeRegistrations: empty,
    getExtensionEntities: empty,
    getDocuments: async () => [{
      id: 'doc_example', filePath: '[test]', type: 'document', title: 'Example document',
      name: 'Example document', path: 'example', tags: [], content: 'Sample text',
    }],
  };
  const server = createGraphMcpServer({ index: createMcpEntityIndex(source) });
  const client = new Client({ name: 'graph-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    expect(tools.find((tool) => tool.name === 'list_entities')?.inputSchema.properties?.type)
      .toMatchObject({ enum: [...CORE_ENTITY_TYPES] });
    const extensions = await client.callTool({ name: 'list_extension_types', arguments: {} });
    expect(extensions.isError).toBeUndefined();
    expect(initialize).not.toHaveBeenCalled();
    const result = await client.callTool({ name: 'get_entity', arguments: { type: 'document', id: 'doc_example' } });
    expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('Example document') }]);
    expect(initialize).toHaveBeenCalledOnce();
  } finally {
    await client.close();
    await server.close();
  }
});
