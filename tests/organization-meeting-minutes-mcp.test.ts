import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import {
  organizationMeetingMinutesRuntimeTools,
  runLocalMcpServer,
  type LocalMcpRuntimeTool,
  type OrganizationMeetingMinutesOptions,
} from '../src/mcp-runtime.js';
import { MCP_OPTIONAL_TOOL_CATEGORIES, parseMcpToolProfile } from '../src/tools/mcp-tool-profile.js';

const [list, detail] = MCP_OPTIONAL_TOOL_CATEGORIES.meetings;
const session = {
  authKind: 'brainbase-jwt', principalKind: 'human', personId: 'person-1',
  organizationId: 'org-1', projectCodes: ['project-a'],
};

function entry(id: string, status: string, project = 'project-a') {
  const minutesId = `minutes-${id}`;
  const versionId = `version-${id}`;
  return {
    meeting: { meeting_id: id, project_codes: [project] },
    minutes: [{ minutes_id: minutesId, current_version_id: versionId,
      ...(status === 'withdrawn' ? { withdrawal: { actor_id: 'person-1' } } : {}) }],
    current_version_states: [{ minutes_id: minutesId, version_id: versionId,
      status: status === 'withdrawn' ? 'confirmed' : status }],
    versions: [
      { minutes_id: minutesId, version_id: 'old', body: 'historical body' },
      { minutes_id: minutesId, version_id: versionId, body: `body-${id}`,
        ...(status === 'pending' ? {} : { confirmation: { version_id: versionId } }) },
    ],
  };
}

const entries = {
  confirmed: entry('confirmed', 'confirmed'),
  pending: entry('pending', 'pending'),
  hidden: entry('hidden', 'pending'),
  withdrawn: entry('withdrawn', 'withdrawn'),
  foreign: entry('foreign', 'confirmed', 'project-b'),
  personal: entry('personal', 'confirmed'),
  unknown: entry('unknown', 'confirmed'),
  stale: entry('stale', 'confirmed'),
};
entries.stale.current_version_states[0].version_id = 'old';
entries.stale.versions[1].confirmation = { version_id: 'old' };

const options: OrganizationMeetingMinutesOptions = {
  verifiedSession: session,
  startupProfile: parseMcpToolProfile('full'),
  requestProfile: parseMcpToolProfile('core,meetings'),
  definitions: [list, detail].map((name) => ({ name, inputSchema: { type: 'object' } })),
  visibility(verified, id) {
    expect(verified).toEqual(session);
    if (id === 'unknown') return undefined;
    return {
      source: id === 'personal' ? 'personal' : 'project',
      readablePendingVersionIds: new Set(['version-pending']),
    };
  },
  bind: vi.fn((name, filters) => (args) => {
    const data = name === list
      ? filters.list({
        meetings: Object.values(entries).map(({ meeting, minutes, current_version_states }) =>
          ({ meeting, minutes, current_version_states })),
        next_cursor: 'next-page',
      })
      : filters.detail(entries[args.meeting_id as keyof typeof entries]);
    return {
      content: [{ type: 'text', text: JSON.stringify(data ?? { error: { code: 'meeting_minutes_not_found' } }) }],
      ...(data === null ? { isError: true } : {}),
    };
  }),
};

async function withClient(
  settings: OrganizationMeetingMinutesOptions,
  check: (client: Client) => Promise<void>,
  hostTools: readonly LocalMcpRuntimeTool[] = [],
) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const runtime = await runLocalMcpServer({
    name: 'brainbase', version: '1.0.0',
    tools: [...hostTools, ...organizationMeetingMinutesRuntimeTools(settings)],
    transport: serverTransport,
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

describe('organization meeting minutes MCP extension', () => {
  it('returns only confirmed and caller-visible pending current versions from organization sources', async () => {
    await withClient(options, async (client) => {
      expect((await client.listTools()).tools.map(({ name }) => name)).toEqual([list, detail]);
      const output = await client.callTool({ name: list });
      expect(JSON.stringify(output)).not.toContain('historical body');
      const text = (output.content as Array<{ text: string }>)[0].text;
      const result = JSON.parse(text);
      expect(result.meetings.map((item: typeof entries.confirmed) => item.meeting.meeting_id))
        .toEqual(['confirmed', 'pending']);
      expect(result.next_cursor).toBe('next-page');

      for (const id of ['confirmed', 'pending']) {
        const response = await client.callTool({ name: detail, arguments: { meeting_id: id } });
        expect(response.isError).toBeUndefined();
        expect(JSON.stringify(response)).toContain(`body-${id}`);
        expect(JSON.stringify(response)).not.toContain('historical body');
      }
      for (const id of ['hidden', 'withdrawn', 'foreign', 'personal', 'unknown', 'stale']) {
        const response = await client.callTool({ name: detail, arguments: { meeting_id: id } });
        expect(response.isError).toBe(true);
        expect(JSON.stringify(response)).toContain('meeting_minutes_not_found');
      }
      vi.mocked(options.bind).mockClear();
      const response = await client.callTool({ name: list, arguments: { project_code: 'project-b' } });
      expect(response.isError).toBe(true);
      expect(options.bind).not.toHaveBeenCalled();
    });
  });

  it.each(['oauth', 'bot-mcp', 'bot_mcp_read_v1'])('preserves host-registered %s minutes handlers', async (authKind) => {
    const handler = vi.fn(() => ({ content: [{ type: 'text' as const, text: authKind }] }));
    const hostTools = options.definitions.map((definition) => ({ definition, handler }));
    await withClient({ ...options, verifiedSession: { ...session, authKind } }, async (client) => {
      expect((await client.listTools()).tools.map(({ name }) => name)).toEqual([list, detail]);
      for (const name of [list, detail]) {
        const result = await client.callTool({ name });
        expect(result.content).toEqual([{ type: 'text', text: authKind }]);
      }
      expect(handler).toHaveBeenCalledTimes(2);
    }, hostTools);
  });

  it.each([
    { verifiedSession: undefined },
    { verifiedSession: { ...session, principalKind: 'bot' } },
    { verifiedSession: { ...session, principalKind: 'agent' } },
    { verifiedSession: { ...session, authKind: 'oauth' } },
    { verifiedSession: { ...session, authKind: 'bot-mcp' } },
    { verifiedSession: { ...session, authKind: 'shared-bearer' } },
    { verifiedSession: { ...session, organizationId: '' } },
    { startupProfile: parseMcpToolProfile('core') },
    { requestProfile: parseMcpToolProfile('core') },
  ])('keeps both tools out of listing and dispatch when the extension is denied (%j)', async (overrides) => {
    vi.mocked(options.bind).mockClear();
    await withClient({ ...options, ...overrides }, async (client) => {
      expect((await client.listTools()).tools).toEqual([]);
      for (const name of [list, detail]) {
        expect((await client.callTool({ name })).isError).toBe(true);
      }
      expect(options.bind).not.toHaveBeenCalled();
    });
  });
});
