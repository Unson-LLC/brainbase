import publicContract from '../contracts/brainbase-public-contract.v1.json';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createFixturePersonalOs } from './fixtures.js';
import { canonicalResolutionGraph } from './canonical-resolution-fixture.js';
import { callBrainbaseTool, createServer, toolDefinitions, toolsForMcpHttpAuth } from '../src/server.js';

const dirs: string[] = [];

async function fixtureDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'brainbase-mcp-'));
  dirs.push(dir);
  await createFixturePersonalOs(dir);
  return dir;
}

function createClient(dataDir?: string): { client: Client; transport: StdioClientTransport } {
  const client = new Client({
    name: 'brainbase-contract-test',
    version: '0.0.0'
  });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['dist/index.js'],
    env: dataDir
      ? {
          ...process.env,
          BRAINBASE_PERSONAL_OS_DIR: dataDir
        }
      : process.env
  });

  return { client, transport };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('MCP contract', () => {
  it('C-6 lists exactly the v1 tools', () => {
    expect(toolDefinitions.map(tool => tool.name).sort()).toEqual(
      publicContract.mcp.toolGroups.find(group => group.id === 'local')!.tools!.map(tool => tool.name),
    );
    const firstValue = toolDefinitions.find((tool) => tool.name === 'brainbase_onboarding_first_value');
    expect(firstValue?.inputSchema).toMatchObject({
      type: 'object',
      required: ['runId', 'action'],
      properties: {
        action: { enum: ['record', 'review'] },
        answerHash: { type: 'string' },
        usedCanonicalIds: { type: 'array' },
        verdict: { enum: ['useful', 'not_useful'] }
      }
    });
    const review = toolDefinitions.find((tool) => tool.name === 'brainbase_onboarding_review');
    expect((review?.inputSchema as { properties?: { actions?: { minItems?: number } } }).properties?.actions?.minItems).toBe(1);
    const reviewItem = (review?.inputSchema as {
      properties?: {
        actions?: {
          items?: {
            type?: string;
            required?: string[];
            oneOf?: unknown[];
            properties?: Record<string, { type?: string; enum?: string[] }>;
          };
        };
      };
    }).properties?.actions?.items;
    expect(reviewItem?.oneOf).toBeUndefined();
    expect(reviewItem?.type).toBe('object');
    expect(reviewItem?.required).toEqual(['candidateId', 'decision', 'reason']);
    expect(reviewItem?.properties?.decision).toMatchObject({ type: 'string', enum: ['approve', 'edit', 'reject', 'merge'] });
    expect(reviewItem?.properties).toHaveProperty('payload');
    expect(reviewItem?.properties).toHaveProperty('mergeIntoCandidateId');
    const resolver = toolDefinitions.find(tool => tool.name === 'resolve_entity');
    expect(resolver).toMatchObject({
      name: 'resolve_entity',
      inputSchema: {
        type: 'object',
        required: ['text', 'asOf'],
        additionalProperties: false,
        properties: {
          projectScope: {
            properties: {
              policy: { enum: ['strict', 'prefer_project', 'allow_global_fallback'] }
            }
          }
        }
      }
    });
    for (const toolName of ['audit_ontology', 'infer_decisions']) {
      const tool = toolDefinitions.find((candidate) => candidate.name === toolName);
      expect((tool?.inputSchema as { properties?: { ontologyVersion?: { enum?: string[] } } })
        .properties?.ontologyVersion?.enum).toEqual(['0.0.0', '1.0.0', '2.0.0']);
    }
  });

  it('S-4 lists v1 tools through stdio server startup', async () => {
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'local');
    const { client, transport } = createClient();

    await client.connect(transport);
    try {
      const result = await client.listTools();
      expect(result.tools.map((tool) => tool.name)).toEqual([
        'get_context',
        'list_entities',
        'search',
        'search_personal_kg',
        'personal_knowledge_context',
        'personal_knowledge_register',
        'personal_knowledge_reject',
        'personal_knowledge_search',
        'onboarding_status',
        'brainbase_onboarding_start',
        'brainbase_onboarding_get',
        'brainbase_onboarding_ingest',
        'brainbase_onboarding_review',
        'brainbase_onboarding_first_value',
        'get_ontology',
        'audit_ontology',
        'infer_decisions',
        'ontology_impact',
        'resolve_entity',
        'brainbase_knowledge_retrieve',
        'brainbase_knowledge_event_record',
        'list_my_tasks',
        'brainbase_resolve_turn'
      ]);
    } finally {
      await client.close();
    }
  });

  it('dispatches list_my_tasks with the caller agent token through the existing queue API', async () => {
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'local');
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe('https://tasks.example/api/companion/agent-mcp/queue/tasks?limit=2');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer caller-token');
      return Response.json({ items: [], next_cursor: null });
    });
    const result = await callBrainbaseTool('list_my_tasks', { limit: 2 }, {
      taskReadback: {
        apiUrl: 'https://tasks.example',
        getAgentTaskToken: async () => 'caller-token',
        token: 'unused-service-token',
        fetch,
      },
    });
    expect(result).toMatchObject({ status: 'ok', queue: { items: [], next_cursor: null } });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('uses the host grant to select tools before applying the requested schema profile', () => {
    const publicTool: Tool = { name: 'read', inputSchema: { type: 'object', additionalProperties: false } };
    const draftTool: Tool = {
      name: 'draft',
      inputSchema: { type: 'object', properties: { note: { type: ['string', 'null'] } } },
    };
    const hostCatalog = {
      publishedTools: [publicTool],
      oauthAdditionalTools: [draftTool],
      oauthToolNames: vi.fn((scopes?: readonly string[], contract?: string) =>
        new Set(contract === 'verified' ? scopes : [])),
      selectBotTools: () => [],
    };
    expect(toolsForMcpHttpAuth(hostCatalog, 'oauth', ['draft'])).toEqual([]);
    expect(toolsForMcpHttpAuth(hostCatalog, 'oauth', ['draft'], 'standard', null, 'verified')).toEqual([draftTool]);
    const gemini = toolsForMcpHttpAuth(hostCatalog, 'oauth', ['draft'], 'gemini', null, 'verified');
    expect(gemini.map(({ name }) => name)).toEqual(['draft']);
    expect(gemini[0].inputSchema.properties?.note).toMatchObject({ type: 'string', nullable: true });
    expect(draftTool.inputSchema.properties?.note).toEqual({ type: ['string', 'null'] });
    expect(toolsForMcpHttpAuth(hostCatalog, 'shared-bearer')).toEqual([publicTool]);
  });

  it('managed_cloud advertises only the four personal-knowledge tools', async () => {
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'managed_cloud');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({
      name: 'brainbase-managed-contract-test',
      version: '0.0.0'
    });
    const server = createServer();

    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const result = await client.listTools();
      expect(result.tools.map((tool) => tool.name)).toEqual([
        'personal_knowledge_context',
        'personal_knowledge_register',
        'personal_knowledge_reject',
        'personal_knowledge_search'
      ]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('managed_cloud rejects legacy local tools before accessing a local Personal OS', async () => {
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'managed_cloud');
    await expect(callBrainbaseTool('search_personal_kg', {
      dataDir: '/path/that/must/not/be opened',
      query: 'secret'
    })).rejects.toThrow(/managed_cloud Personal Knowledge MCP only permits/);
  });

  it('resolves text against Graph v2 over stdio without returning plaintext or local paths', async () => {
    const dataDir = await fixtureDir();
    await writeFile(join(dataDir, 'graph.json'), `${JSON.stringify(canonicalResolutionGraph, null, 2)}\n`, 'utf8');
    const { client, transport } = createClient(dataDir);
    await client.connect(transport);
    try {
      const result = await client.callTool({
        name: 'resolve_entity',
        arguments: {
          text: 'Atlas導入は田中さんが担当する',
          asOf: '2026-08-17T00:00:00.000Z',
          projectScope: { projectIds: ['project-atlas'], policy: 'strict' },
          mentionSpans: [{ start: 8, end: 12 }]
        }
      });
      const text = result.content[0]?.type === 'text' ? result.content[0].text : '{}';
      const payload = JSON.parse(text);
      expect(payload).toMatchObject({
        status: 'verified',
        receipt: {
          graphSchemaVersion: 2,
          resolutionStatus: 'complete',
          source: { status: 'complete' },
          request: { projectScope: { policy: 'strict' } },
          summary: { resolved: 2, ambiguous: 0, unresolved: 0 }
        }
      });
      expect(text).not.toContain('Atlas導入は田中さんが担当する');
      expect(text).not.toContain(dataDir);
    } finally {
      await client.close();
    }
  });

  it('retrieves Graph v2 scoped context and canonical search results over actual stdio', async () => {
    const dataDir = await fixtureDir();
    await writeFile(join(dataDir, 'graph.json'), `${JSON.stringify(canonicalResolutionGraph, null, 2)}\n`, 'utf8');
    const { client, transport } = createClient(dataDir);
    await client.connect(transport);
    try {
      const contextCall = await client.callTool({
        name: 'get_context',
        arguments: { project: 'project-atlas', as_of: '2026-08-17T00:00:00.000Z' }
      });
      const contextText = contextCall.content[0]?.type === 'text' ? contextCall.content[0].text : '{}';
      expect(JSON.parse(contextText).canonicalGraph).toMatchObject({
        schemaVersion: 2,
        project: { id: 'project-atlas' },
        authority: 'local_graph'
      });

      const searchCall = await client.callTool({
        name: 'search',
        arguments: { query: '田中さん', project: 'project-atlas', as_of: '2026-08-17T00:00:00.000Z' }
      });
      const searchText = searchCall.content[0]?.type === 'text' ? searchCall.content[0].text : '{}';
      expect(JSON.parse(searchText).results[0]).toMatchObject({
        canonicalEntityId: 'person-tanaka-atlas',
        recordClass: 'canonical',
        authority: 'local_graph'
      });
    } finally {
      await client.close();
    }
  });

  it('distinguishes v1 migration, unavailable Graph, and invalid Graph from unresolved mentions', async () => {
    const v1Dir = await fixtureDir();
    await writeFile(join(v1Dir, 'graph.json'), `${JSON.stringify({
      version: 1,
      owner: { name: 'Owner' },
      entities: []
    }, null, 2)}\n`, 'utf8');
    await expect(callBrainbaseTool('resolve_entity', {
      dataDir: v1Dir,
      text: 'Atlas',
      asOf: '2026-08-17T00:00:00.000Z'
    })).resolves.toEqual({
      status: 'migration_required',
      graphSchemaVersion: 1,
      requiredAction: 'migrate_graph_v2'
    });

    const unavailableDir = await mkdtemp(join(tmpdir(), 'brainbase-mcp-unavailable-'));
    dirs.push(unavailableDir);
    await expect(callBrainbaseTool('resolve_entity', {
      dataDir: unavailableDir,
      text: 'Atlas',
      asOf: '2026-08-17T00:00:00.000Z'
    })).resolves.toMatchObject({
      status: 'unverified',
      receipt: {
        resolutionStatus: 'blocked',
        source: { status: 'unavailable', issueCodes: ['graph_unavailable'] },
        summary: null,
        mentions: []
      }
    });

    const invalidDir = await mkdtemp(join(tmpdir(), 'brainbase-mcp-invalid-'));
    dirs.push(invalidDir);
    await writeFile(join(invalidDir, 'graph.json'), '{"version":2,"secret":"do-not-leak"', 'utf8');
    const invalid = await callBrainbaseTool('resolve_entity', {
      dataDir: invalidDir,
      text: 'Atlas',
      asOf: '2026-08-17T00:00:00.000Z'
    });
    expect(invalid).toMatchObject({
      status: 'unverified',
      receipt: {
        resolutionStatus: 'blocked',
        source: { status: 'invalid', issueCodes: ['graph_invalid'] },
        summary: null,
        mentions: []
      }
    });
    expect(JSON.stringify(invalid)).not.toContain('do-not-leak');
    expect(JSON.stringify(invalid)).not.toContain(invalidDir);

    const malformedV1Dir = await mkdtemp(join(tmpdir(), 'brainbase-mcp-invalid-v1-'));
    dirs.push(malformedV1Dir);
    await writeFile(join(malformedV1Dir, 'graph.json'), '{"version":1,"entities":"not-an-array"}', 'utf8');
    await expect(callBrainbaseTool('resolve_entity', {
      dataDir: malformedV1Dir,
      text: 'Atlas',
      asOf: '2026-08-17T00:00:00.000Z'
    })).resolves.toMatchObject({
      status: 'unverified',
      receipt: { resolutionStatus: 'blocked', source: { status: 'invalid' } }
    });
  });

  it('validates resolver input before Graph availability is evaluated', async () => {
    const unavailableDir = await mkdtemp(join(tmpdir(), 'brainbase-mcp-input-'));
    dirs.push(unavailableDir);
    await expect(callBrainbaseTool('resolve_entity', {
      dataDir: unavailableDir,
      text: '短文',
      asOf: '2026-08-17T00:00:00.000Z',
      mentionSpans: [{ start: 0, end: 99 }]
    })).rejects.toThrow(/mention span must be within text/);
    await expect(callBrainbaseTool('resolve_entity', {
      dataDir: unavailableDir,
      text: 'Atlas',
      asOf: '2026-08-17T00:00:00.000Z',
      projectScope: { projectIds: ['project-atlas'], policy: 'global' }
    })).rejects.toThrow();
  });

  it('S-4 calls v1 tools through stdio server startup with BRAINBASE_PERSONAL_OS_DIR', async () => {
    const dataDir = await fixtureDir();
    const { client, transport } = createClient(dataDir);

    await client.connect(transport);
    try {
      const context = await client.callTool({
        name: 'get_context',
        arguments: {}
      });
      expect(JSON.stringify(context.content)).toContain('Owner');
      expect(JSON.stringify(context.content)).toContain('Personal OS');

      const entities = await client.callTool({
        name: 'list_entities',
        arguments: { type: 'person' }
      });
      expect(JSON.stringify(entities.content)).toContain('Jordan');

      const allSearch = await client.callTool({
        name: 'search',
        arguments: { query: 'Jordan' }
      });
      const retrieval = JSON.parse(allSearch.content[0]?.type === 'text' ? allSearch.content[0].text : '{}');
      expect(retrieval.results).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Jordan', recordClass: 'canonical' })]));
      expect(retrieval.absenceConfirmed).toBe(false);

      const search = await client.callTool({
        name: 'search_personal_kg',
        arguments: { query: 'local MCP' }
      });
      expect(JSON.stringify(search.content)).toContain('personal-kg');

      const status = await client.callTool({
        name: 'onboarding_status',
        arguments: {}
      });
      const statusText = status.content[0]?.type === 'text' ? status.content[0].text : '{}';
      expect(JSON.parse(statusText)).toMatchObject({
        localBackend: { connected: true, backend: 'local' },
        agentMcp: { status: 'not_verified' },
        operationallyReady: false
      });
    } finally {
      await client.close();
    }
  });

  // Includes a real server process and multiple disk-backed tool round trips.
  // The shared Node 20 CI runner exceeded 5s (5433ms); allow contention here
  // without relaxing the timeout for the rest of the contract suite.
  it('connected-world onboarding completes start through first-value review over stdio', async () => {
    const dataDir = await fixtureDir();
    const { client, transport } = createClient(dataDir);
    await client.connect(transport);
    try {
      const started = await client.callTool({ name: 'brainbase_onboarding_start', arguments: {
        valueTarget: 'いまの重要案件を知る',
        sources: [{ id: 'drive-alpha', mode: 'drive', status: 'ready', evidencePointer: 'drive://folder/alpha', permissionScope: ['folder:alpha'] }]
      } });
      const run = JSON.parse(started.content[0]?.type === 'text' ? started.content[0].text : '{}');
      expect(run).toMatchObject({ path: 'warm', state: 'source_ready' });
      expect(run.runId).toBe(run.id);

      const ingested = await client.callTool({ name: 'brainbase_onboarding_ingest', arguments: {
        runId: run.id,
        source: { sourceId: 'drive-alpha', evidencePointer: 'drive://folder/alpha', contentHash: `sha256:${'a'.repeat(64)}`, permissionSnapshot: { scopes: ['folder:alpha'] }, collectionStatus: 'collected' },
        candidates: [{ kind: 'project', payload: { name: 'Alpha Launch' }, observationClass: 'observed', evidenceId: 'drive-item-1' }]
      } });
      const candidateRun = JSON.parse(ingested.content[0]?.type === 'text' ? ingested.content[0].text : '{}');
      const candidateId = candidateRun.candidates[0].id;

      const reviewed = await client.callTool({ name: 'brainbase_onboarding_review', arguments: {
        runId: run.id,
        actions: [{ candidateId, decision: 'approve', reason: 'folder metadataで確認済み' }]
      } });
      const promotedRun = JSON.parse(reviewed.content[0]?.type === 'text' ? reviewed.content[0].text : '{}');
      expect(promotedRun.promotedCanonicalIds).toContainEqual(expect.stringMatching(/^project-/));

      await client.callTool({ name: 'brainbase_onboarding_first_value', arguments: {
        runId: run.id, action: 'record', answerHash: `sha256:${'b'.repeat(64)}`, usedCanonicalIds: [promotedRun.promotedCanonicalIds[0]]
      } });
      const completed = await client.callTool({ name: 'brainbase_onboarding_first_value', arguments: {
        runId: run.id, action: 'review', verdict: 'useful', missingContext: ['期限']
      } });
      const completedRun = JSON.parse(completed.content[0]?.type === 'text' ? completed.content[0].text : '{}');
      expect(completedRun).toMatchObject({ state: 'first_value_answer_reviewed', firstValueReview: { verdict: 'useful', withinTargetSeconds: true } });

      const context = await client.callTool({ name: 'search', arguments: { query: 'Alpha Launch' } });
      expect(JSON.stringify(context.content)).toContain('Alpha Launch');
    } finally {
      await client.close();
    }
  }, 15_000);

  it('S-8 fails loudly through stdio when canonical SSOT is malformed', async () => {
    const dataDir = await fixtureDir();
    await writeFile(join(dataDir, 'relationships.json'), '{"version":1,"relationships":[{"id":"r1","person":"","context":"missing person"}]}');
    const { client, transport } = createClient(dataDir);

    await client.connect(transport);
    try {
      await expect(client.callTool({
        name: 'get_context',
        arguments: {}
      })).rejects.toThrow(/String must contain at least 1 character|canonical SSOT|relationships/);
    } finally {
      await client.close();
    }
  });

  it('C-6 returns deterministic JSON-compatible tool results from fixture SSOT', async () => {
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'local');
    const dataDir = await fixtureDir();

    await expect(callBrainbaseTool('get_context', { dataDir })).resolves.toMatchObject({
      owner: { name: 'Owner' }
    });
    await expect(callBrainbaseTool('list_entities', { dataDir, type: 'person' })).resolves.toMatchObject({
      entities: expect.arrayContaining([
        expect.objectContaining({ name: 'Jordan' })
      ])
    });
    await expect(callBrainbaseTool('search_personal_kg', { dataDir, query: 'local MCP' })).resolves.toMatchObject({
      results: expect.arrayContaining([
        expect.objectContaining({ source: 'personal-kg' })
      ])
    });
    await expect(callBrainbaseTool('onboarding_status', { dataDir })).resolves.toMatchObject({
      localBackend: { connected: true, backend: 'local' },
      agentMcp: { status: 'not_verified' },
      operationallyReady: false
    });
    await expect(callBrainbaseTool('get_ontology')).resolves.toMatchObject({ version: '2.0.0' });
    await expect(callBrainbaseTool('audit_ontology', { dataDir })).resolves.toMatchObject({
      status: 'complete',
      ontologyVersion: '2.0.0',
      violationCount: 0
    });
    await expect(callBrainbaseTool('infer_decisions', { dataDir, asOf: '2026-08-03T00:00:00.000Z' })).resolves.toMatchObject({
      ontologyVersion: '2.0.0',
      activeDecisionIds: ['decision-local-only']
    });
    await expect(callBrainbaseTool('infer_decisions', {
      dataDir,
      asOf: '2026-08-03T09:00:00+09:00'
    })).resolves.toMatchObject({
      ontologyVersion: '2.0.0',
      asOf: '2026-08-03T09:00:00+09:00'
    });
    await expect(callBrainbaseTool('audit_ontology', {
      dataDir,
      ontologyVersion: '0.0.0'
    })).resolves.toMatchObject({
      status: 'complete',
      ontologyVersion: '0.0.0'
    });
    await expect(callBrainbaseTool('audit_ontology', {
      dataDir,
      ontologyVersion: '1.0.0'
    })).resolves.toMatchObject({
      status: 'complete',
      ontologyVersion: '1.0.0'
    });
    await expect(callBrainbaseTool('infer_decisions', {
      dataDir,
      asOf: '2026-08-03T00:00:00.000Z',
      ontologyVersion: '0.0.0'
    })).resolves.toMatchObject({
      ontologyVersion: '0.0.0',
      evidence: []
    });
    await expect(callBrainbaseTool('audit_ontology', {
      dataDir,
      ontologyVersion: '9.9.9'
    })).rejects.toThrow(/Unsupported ontology version/);
    await expect(callBrainbaseTool('ontology_impact', { fromVersion: '0.0.0' })).resolves.toMatchObject({
      toVersion: '2.0.0',
      supported: true
    });
  });

  it('uses the Graph v2 release binding by default through ontology MCP tools', async () => {
    const dataDir = await fixtureDir();
    const graphPath = join(dataDir, 'graph.json');
    const graph = JSON.parse(await readFile(graphPath, 'utf8'));
    graph.ontology.version = '1.0.0';
    await writeFile(graphPath, `${JSON.stringify(graph, null, 2)}\n`);

    await expect(callBrainbaseTool('audit_ontology', { dataDir })).resolves.toMatchObject({
      ontologyVersion: '1.0.0'
    });
    await expect(callBrainbaseTool('infer_decisions', { dataDir })).resolves.toMatchObject({
      ontologyVersion: '1.0.0'
    });
  });

  it('rejects review fields that do not belong to the selected decision', async () => {
    await expect(callBrainbaseTool('brainbase_onboarding_review', {
      runId: 'run-1',
      actions: [{ candidateId: 'candidate-1', decision: 'merge', reason: '同一', mergeIntoCandidateId: 'candidate-2', payload: { name: 'ignored' } }]
    })).rejects.toThrow();
  });

  it('C-6 suppresses decision inference when another canonical snapshot surface is invalid', async () => {
    const dataDir = await fixtureDir();
    const graphPath = join(dataDir, 'graph.json');
    const graph = JSON.parse(await readFile(graphPath, 'utf8'));
    graph.entities.push({ ...graph.entities[0] });
    await writeFile(graphPath, `${JSON.stringify(graph, null, 2)}\n`, 'utf8');

    await expect(callBrainbaseTool('audit_ontology', { dataDir })).resolves.toMatchObject({
      status: 'complete',
      violations: [expect.objectContaining({ ruleId: 'ONT-ENTITY-ID-UNIQUE' })]
    });
    await expect(callBrainbaseTool('infer_decisions', {
      dataDir,
      asOf: '2026-08-03T00:00:00.000Z'
    })).resolves.toMatchObject({
      status: 'invalid',
      activeDecisionIds: [],
      violations: [expect.objectContaining({ ruleId: 'ONT-ENTITY-ID-UNIQUE' })]
    });
  });
});


describe('Personal Knowledge reject MCP contract', () => {
  it('publishes reject as a write accepting event_id only', () => {
    expect(toolDefinitions.find(tool => tool.name === 'personal_knowledge_reject')).toMatchObject({
      annotations: { readOnlyHint: false },
      inputSchema: { required: ['event_id'], additionalProperties: false, properties: { event_id: { type: 'string' } } }
    });
    const tool = toolDefinitions.find(tool => tool.name === 'personal_knowledge_reject')!;
    expect(Object.keys(tool.inputSchema.properties)).toEqual(['event_id']);
  });

  it.each(['owner', 'owner_person_id', 'organization', 'organization_id', 'action', 'tenant'])('reject refuses extra input field %s before runtime access', async (key) => {
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'managed_cloud');
    await expect(callBrainbaseTool('personal_knowledge_reject', { event_id: 'event-1', [key]: 'override' })).rejects.toThrow(/Unrecognized key/);
  });

  it('rejects local retraction without network calls or file writes when mode is unset', async () => {
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', '');
    vi.stubEnv('BRAINBASE_PERSONAL_KG_STORAGE_MODE', '');
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_CONTEXT', '');
    vi.stubEnv('BRAINBASE_PERSONAL_CONTEXT', '');
    const dataDir = await mkdtemp(join(tmpdir(), 'brainbase-mcp-'));
    dirs.push(dataDir);
    vi.stubEnv('BRAINBASE_PERSONAL_OS_DIR', dataDir);
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const before = await readdir(dataDir, { recursive: true });
    expect(before).toEqual([]);

    await expect(callBrainbaseTool('personal_knowledge_reject', { event_id: 'event-1' })).rejects.toThrow(/local retraction is not supported/);

    expect(fetch).not.toHaveBeenCalled();
    expect(await readdir(dataDir, { recursive: true })).toEqual(before);
  });

  it('managed reject uses fresh configured identity and token per request', async () => {
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'managed_cloud');
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_API_URL', 'https://knowledge.example.test');
    const calls: Array<{ path: string; authorization: string | null }> = [];
    for (const owner of ['first', 'second']) {
      const context = { contract_version: 1, scope: 'personal_owned', owner_person_id: owner, organization_id: null, source_id: 'test' };
      vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_CONTEXT', Buffer.from(JSON.stringify(context)).toString('base64url'));
      vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_TOKEN', `${owner}-token`);
      vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
        calls.push({ path: input, authorization: new Headers(init.headers).get('authorization') });
        if (input.endsWith('/context')) return new Response(JSON.stringify({ context }));
        expect(JSON.parse(String(init.body))).toEqual({ event_id: 'event-1', action: 'reject' });
        return new Response(JSON.stringify({ event_id: 'event-1', action: 'reject', semantic_state: 'retracted' }));
      });
      await expect(callBrainbaseTool('personal_knowledge_reject', { event_id: ' event-1 ' })).resolves.toMatchObject({ semantic_state: 'retracted' });
    }
    expect(calls.map(call => call.authorization)).toEqual(['Bearer first-token', 'Bearer first-token', 'Bearer second-token', 'Bearer second-token']);
  });
});
