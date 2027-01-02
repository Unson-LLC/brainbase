import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it, vi } from 'vitest';
import { JUDGMENT_HISTORY_CONTRACT_VERSION, JUDGMENT_HISTORY_RECORD_SCHEMA } from '../src/judgment-history.js';
import {
  organizationJudgmentHistoryRuntimeTools,
  runLocalMcpServer,
  validateMcpToolSchemaPortability,
  type OrganizationJudgmentHistoryOptions,
} from '../src/mcp-runtime.js';
import { MCP_OPTIONAL_TOOL_CATEGORIES, parseMcpToolProfile } from '../src/tools/mcp-tool-profile.js';

const [list, detail] = MCP_OPTIONAL_TOOL_CATEGORIES.judgment_history;
const session = {
  authKind: 'brainbase-jwt', principalKind: 'human', personId: 'per_1',
  organizationId: 'org-1', tenantId: 'tenant-1', projectCodes: ['project-a'],
};
const recordId = 'a'.repeat(64);
const record = {
  schema_version: JUDGMENT_HISTORY_RECORD_SCHEMA,
  record_id: recordId,
  entrypoint: 'company_os',
  recorded_at: '2026-12-04T00:00:00.000Z',
  project_code: 'project-a',
  turn_ref: `${recordId}/${recordId}`,
  judgment: { status: 'resolved', summary: 'Fabrikam', reason: null, selected_references: null, alternatives: null },
  execution: { status: 'completed', result_summary: null, outcome_status: 'unknown' },
  missing_fields: [],
};
const envelope = {
  contract_version: JUDGMENT_HISTORY_CONTRACT_VERSION,
  status: 'available',
  scope: { organization_id: 'org-1', tenant_id: 'tenant-1', person_id: 'per_1', project_codes: ['project-a'] },
  coverage: { complete: true, total: 2, storage: 'server', reason: null, sources: [] },
};

function settings(get: OrganizationJudgmentHistoryOptions['get']): OrganizationJudgmentHistoryOptions {
  return { verifiedSession: session, startupProfile: null, requestProfile: null, get };
}

async function withClient(options: OrganizationJudgmentHistoryOptions, check: (client: Client) => Promise<void>) {
  const [clientTransport, transport] = InMemoryTransport.createLinkedPair();
  const runtime = await runLocalMcpServer({
    name: 'brainbase', version: '1.0.0', transport, schemaProfile: 'gemini',
    tools: organizationJudgmentHistoryRuntimeTools(options),
  });
  const client = new Client({ name: 'organization-client', version: '1.0.0' });
  try {
    await client.connect(clientTransport);
    await check(client);
  } finally {
    await client.close();
    await runtime.close();
  }
}

function payload(result: Awaited<ReturnType<Client['callTool']>>) {
  return JSON.parse((result.content as [{ text: string }])[0].text);
}

it('lists, searches and pages authorized history and reads detail through the Gemini MCP transport', async () => {
  const get = vi.fn(async (_session: typeof session, path: string) => {
    const url = new URL(path, 'https://example.test');
    if (url.pathname.endsWith(recordId)) return Response.json({ ...envelope, record });
    const cursor = url.searchParams.get('cursor');
    const records = cursor ? [record] : [{ ...record, judgment: { ...record.judgment, summary: 'Other' } }];
    return Response.json({
      ...envelope, records,
      filters: { period: 'all', project: url.searchParams.get('project'), entrypoint: null },
      pagination: { cursor, next_cursor: cursor ? null : 'second+page', limit: 1, returned: 1, has_more: !cursor },
    });
  });
  await withClient(settings(get), async (client) => {
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual([list, detail]);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(validateMcpToolSchemaPortability(tool)).toEqual([]);
    }
    const initial = payload(await client.callTool({ name: list, arguments: { limit: 1 } }));
    expect(initial.records).toHaveLength(1);
    const args = { query: 'FABRIKAM', project_code: 'project-a', limit: 1 };
    const first = payload(await client.callTool({ name: list, arguments: args }));
    expect(first).toMatchObject({ records: [], coverage: { total: null }, pagination: { next_cursor: 'second+page', has_more: true } });
    const second = payload(await client.callTool({ name: list, arguments: { ...args, cursor: first.pagination.next_cursor } }));
    expect(second).toMatchObject({ records: [record], pagination: { returned: 1, next_cursor: null } });
    expect(payload(await client.callTool({ name: detail, arguments: { record_id: recordId } }))).toMatchObject({ record });
    expect(get.mock.calls).toEqual([
      [session, '/api/organization/judgment-history/home?period=all&limit=1'],
      [session, '/api/organization/judgment-history/home?period=all&project=project-a&limit=1'],
      [session, '/api/organization/judgment-history/home?period=all&project=project-a&limit=1&cursor=second%2Bpage'],
      [session, `/api/organization/judgment-history/records/${recordId}`],
    ]);
  });
});

it('accepts organization responses that report the Antigravity source and records', async () => {
  const sources = ['codex', 'claude_code', 'antigravity', 'mana', 'company_os']
    .map((entrypoint) => ({ entrypoint, status: 'available', reason: null }));
  const coverage = { ...envelope.coverage, sources };
  const antigravity = { ...record, entrypoint: 'antigravity' };
  const get = vi.fn(async (_session: typeof session, path: string) => (path.includes('/records/')
    ? Response.json({ ...envelope, coverage, record: antigravity })
    : Response.json({
      ...envelope, coverage, records: [antigravity],
      filters: { period: 'all', project: null, entrypoint: null },
      pagination: { cursor: null, next_cursor: null, limit: 20, returned: 1, has_more: false },
    })));
  await withClient(settings(get), async (client) => {
    const listed = payload(await client.callTool({ name: list, arguments: {} }));
    expect(listed.coverage.sources.map(({ entrypoint }: { entrypoint: string }) => entrypoint)).toContain('antigravity');
    expect(listed.records).toEqual([antigravity]);
    expect(payload(await client.callTool({ name: detail, arguments: { record_id: recordId } }))).toMatchObject({ record: antigravity });
  });
});

it('still rejects an entrypoint outside the contract', async () => {
  const coverage = { ...envelope.coverage, sources: [{ entrypoint: 'gemini', status: 'available', reason: null }] };
  await withClient(settings(vi.fn(async () => Response.json({ ...envelope, coverage, record }))), async (client) => {
    expect(payload(await client.callTool({ name: detail, arguments: { record_id: recordId } })))
      .toEqual({ error: { code: 'judgment_history_invalid_response' } });
  });
});

it('hides tools from unauthenticated and non-human callers and honors both profiles', async () => {
  const get = vi.fn();
  const options = settings(get);
  for (const overrides of [
    { verifiedSession: undefined },
    { verifiedSession: { ...session, authKind: 'unverified' } },
    { verifiedSession: { ...session, principalKind: 'bot' } },
    { startupProfile: parseMcpToolProfile('core') },
    { requestProfile: parseMcpToolProfile('core') },
  ]) {
    await withClient({ ...options, ...overrides }, async (client) => {
      expect((await client.listTools()).tools).toEqual([]);
      expect((await client.callTool({ name: list })).isError).toBe(true);
    });
  }
  expect(get).not.toHaveBeenCalled();
  expect(organizationJudgmentHistoryRuntimeTools({
    ...options, requestProfile: parseMcpToolProfile('core,judgment_history'),
  })).toHaveLength(2);
});

it('rejects scope overrides before making a request', async () => {
  const get = vi.fn();
  await withClient(settings(get), async (client) => {
    for (const args of [{ person_id: 'per_other' }, { organization_id: 'other' }, { project_codes: ['other'] },
      { project_code: 'other' }, { limit: 101 }]) {
      expect((await client.callTool({ name: list, arguments: args })).isError).toBe(true);
    }
    expect((await client.callTool({ name: detail, arguments: { record_id: '../feedback' } })).isError).toBe(true);
  });
  expect(get).not.toHaveBeenCalled();
});

it.each([
  [503, { private: 'secret' }, 'judgment_history_unavailable'],
  [404, { private: 'secret' }, 'judgment_history_record_not_found'],
  [200, { private: 'secret' }, 'judgment_history_invalid_response'],
  [200, { ...envelope, scope: { ...envelope.scope, organization_id: 'other' }, record }, 'judgment_history_invalid_response'],
  [200, { ...envelope, scope: { ...envelope.scope, tenant_id: 'other' }, record }, 'judgment_history_invalid_response'],
  [200, { ...envelope, scope: { ...envelope.scope, person_id: 'per_other' }, record }, 'judgment_history_invalid_response'],
  [200, { ...envelope, record: { ...record, project_code: 'other' } }, 'judgment_history_invalid_response'],
  [200, { ...envelope, record: { ...record, record_id: 'b'.repeat(64) } }, 'judgment_history_invalid_response'],
  [200, { ...envelope, status: 'unavailable', coverage: { complete: false, total: null }, record: null }, 'judgment_history_unavailable'],
] as const)('returns sanitized errors when detail responds with %s', async (status, body, code) => {
  await withClient(settings(async () => Response.json(body, { status })), async (client) => {
    const response = await client.callTool({ name: detail, arguments: { record_id: recordId } });
    expect(response.isError).toBe(true);
    expect(payload(response)).toEqual({ error: { code } });
  });
});
