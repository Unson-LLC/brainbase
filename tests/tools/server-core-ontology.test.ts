import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it, vi } from 'vitest';
import { createGraphMcpServer, createMcpEntityIndex } from '../../src/server.js';
import { CORE_ENTITY_TYPES, getExtensionRegistrations } from '../../src/entity-indexer.js';
import type { EntityTypeRegistration, ExtensionEntity } from '../../src/entity-indexer.js';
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

it('lists registered extension entities and reports an unregistered type explicitly', async () => {
  const empty = async () => [];
  const foundation = {
    objective: [{ id: 'objective_example', type: 'objective', name: 'Example objective', filePath: '', payload: {}, content: '' }],
    model: [{ id: 'model_example', type: 'model', name: 'Example model', filePath: '', payload: {}, content: '' }],
  } as Record<string, ExtensionEntity[]>;
  const source: EntitySource = {
    initialize: async () => {}, getProjects: empty, getPeople: empty, getOrganizations: empty, getBrands: empty,
    getRACIs: empty, getApps: empty, getCustomers: empty, getPartners: empty,
    getDecisions: empty, getGlossaryTerms: empty, getDocuments: empty,
    getExtensionTypeRegistrations: async () => getExtensionRegistrations(),
    getExtensionEntities: async (type) => foundation[type] ?? [],
  };
  const server = createGraphMcpServer({ index: createMcpEntityIndex(source) });
  const client = new Client({ name: 'graph-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const parse = (result: Awaited<ReturnType<typeof client.callTool>>) =>
    JSON.parse((result.content as { text: string }[])[0].text);
  try {
    await client.connect(clientTransport);
    const types = parse(await client.callTool({ name: 'list_extension_types', arguments: {} })) as EntityTypeRegistration[];
    for (const type of ['objective', 'variable', 'model', 'constraint']) {
      expect(types.find((item) => item.type === type), type).toMatchObject({ category: 'extension', defaultSearch: false });
    }

    const objectives = await client.callTool({ name: 'list_extension_entities', arguments: { type: 'objective' } });
    expect(objectives.isError).toBeUndefined();
    expect(parse(objectives)).toEqual([expect.objectContaining({ id: 'objective_example', name: 'Example objective' })]);

    const constraints = await client.callTool({ name: 'list_extension_entities', arguments: { type: 'constraint' } });
    expect(constraints.isError).toBeUndefined();
    expect(parse(constraints)).toEqual([]);

    const unknown = await client.callTool({ name: 'list_extension_entities', arguments: { type: 'not_registered' } });
    expect(unknown.isError).toBe(true);
    expect(parse(unknown)).toEqual({
      status: 'unsupported',
      error: {
        code: 'unsupported_extension_type',
        message: expect.stringContaining('not_registered'),
        type: 'not_registered',
        registered_types: getExtensionRegistrations().map((item) => item.type),
      },
    });

    const byName = parse(await client.callTool({ name: 'resolve_entity', arguments: { query: 'Example model', types: ['model'] } }));
    expect(byName.candidates[0]).toMatchObject({ entity_id: 'model_example', type: 'model' });
    const byId = parse(await client.callTool({ name: 'resolve_entity', arguments: { query: 'objective_example', types: ['objective'] } }));
    expect(byId.candidates[0]).toMatchObject({ entity_id: 'objective_example' });
  } finally {
    await client.close();
    await server.close();
  }
});
