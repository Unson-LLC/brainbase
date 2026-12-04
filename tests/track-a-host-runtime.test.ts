import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createLocalMcpServer } from '../src/mcp-runtime.js';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createOnboardingToolHandler } from '../src/onboarding-tools.js';
import { createPersonalKgIdentityResolver } from '../src/personal-kg-identity.js';
import { searchPersonalKgWithLegacy } from '../src/personal-kg-search.js';
import { createPublicPersonalKnowledgeClient } from '../src/personal-knowledge-client.js';
import { GraphAPISource } from '../src/sources/graphapi-source.js';
import { meetingMinutesToolVisible, parseMcpToolProfile } from '../src/tools/mcp-tool-profile.js';

describe('Track A host runtime ports', () => {
  it('applies a host endpoint default before normalization', () => {
    const options = { defaultApiUrl: 'https://host.example/' };
    expect(loadConfig({}, options).graphApiUrl).toBe('https://host.example');
    expect(loadConfig({ BRAINBASE_GRAPH_API_URL: ' https://graph.example/ ' }, options).graphApiUrl)
      .toBe('https://graph.example');
    expect(loadConfig({ BRAINBASE_GRAPH_API_URL: ' ' }, options).graphApiUrl).toBeUndefined();
  });

  it('uses host Graph request scope without sharing snapshots across scopes', async () => {
    const scopes = new Set<string | null>();
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
      scopes.add(new Headers(options?.headers).get('x-brainbase-projects'));
      expect(options?.redirect).toBe('error');
      return Response.json({ entities: [] });
    });
    try {
      const tokenManager = { getToken: async () => 'token' };
      const source = (projects: string) => new GraphAPISource('https://graph.example', tokenManager, undefined, {
        resolveRequestScope: () => ({ projects }),
      });
      await Promise.all([source('a').initialize(), source('b').initialize()]);
      expect(scopes).toEqual(new Set(['a', 'b']));
    } finally {
      fetch.mockRestore();
    }
  });

  it('authenticates onboarding requests and refuses a project outside the host scope', async () => {
    const claims = Buffer.from(JSON.stringify({ projectCodes: ['one', 'two'] })).toString('base64url');
    const token = `header.${claims}.signature`;
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      Response.json({ id: 'run', status: 'collecting' }));
    const call = createOnboardingToolHandler({
      apiUrl: 'https://host.example',
      configuredProjectCodes: ['one'],
      tokenManager: { getToken: async () => token },
      fetch,
    });
    expect(await call('brainbase_onboarding_get', { project_code: 'two', run_id: 'run' }))
      .toMatchObject({ error: { code: 'brainbase_project_not_accessible' } });
    expect(fetch).not.toHaveBeenCalled();
    expect(await call('brainbase_onboarding_get', { project_code: 'one', run_id: 'run' }))
      .toMatchObject({ status: 'ok', scope: { project_codes: ['one'] } });
    expect(fetch).toHaveBeenCalledWith('https://host.example/api/onboarding/runs/run', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: `Bearer ${token}` }),
      redirect: 'error',
    }));
  });

  it('requires a verified meeting grant and applies the startup tool profile', () => {
    const meeting = 'brainbase_get_meeting_minutes';
    expect(meetingMinutesToolVisible(meeting)).toBe(false);
    expect(meetingMinutesToolVisible(meeting, { verifiedHumanGrant: true, toolProfile: parseMcpToolProfile('core') }))
      .toBe(false);
    expect(meetingMinutesToolVisible(meeting, { verifiedHumanGrant: true, toolProfile: parseMcpToolProfile('core,meetings') }))
      .toBe(true);
    expect(meetingMinutesToolVisible(meeting, { verifiedBotProfile: 'bot_mcp_read_v1' })).toBe(true);
    expect(meetingMinutesToolVisible(meeting, { verifiedBotProfile: 'unknown', verifiedHumanGrant: true })).toBe(false);
    expect(meetingMinutesToolVisible('search_personal_kg', { verifiedHumanGrant: true })).toBe(false);
  });

  it('enforces the same meeting grant on MCP discovery and direct dispatch', async () => {
    const name = 'brainbase_get_meeting_minutes';
    let authorized = false;
    const handler = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'meeting' }] }));
    const server = createLocalMcpServer({
      name: 'test', version: '1',
      tools: [{ definition: { name, inputSchema: { type: 'object' } }, handler }],
      isToolVisible: (tool) => meetingMinutesToolVisible(tool, { verifiedHumanGrant: authorized }),
    });
    const client = new Client({ name: 'test', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    try {
      await client.connect(clientTransport);
      expect((await client.listTools()).tools).toEqual([]);
      expect(await client.callTool({ name })).toMatchObject({ isError: true });
      expect(handler).not.toHaveBeenCalled();
      authorized = true;
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([name]);
      expect(await client.callTool({ name })).toMatchObject({ content: [{ text: 'meeting' }] });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('uses the host identity resolver while rejecting cross-owner access', () => {
    const identity = createPersonalKgIdentityResolver((person) => person === 'alias' ? 'owner' : person);
    const access = { personId: 'alias', actorId: 'owner', organizationId: 'org' };
    expect(identity.requireIdentity(access)).toMatchObject({ owner_person_id: 'owner', actor_person_id: 'owner' });
    expect(identity.isCandidateInScope({ owner_person_id: 'owner', organization_id: 'other' }, access)).toBe(false);
    expect(() => identity.requireIdentity({ ...access, actorId: 'other' }))
      .toThrow('personal_kg_verified_delegation_required');
  });

  it('checks the verified Personal KG owner, organization, and token before POST', async () => {
    const access = { token: 'verified-token', personId: 'person', organizationId: 'tenant', graphOrganizationId: 'org', projectCode: 'one' };
    let token = access.token;
    const context = {
      contract_version: 1, scope: 'organization_private', owner_person_id: 'other',
      organization_id: 'org', source_id: 'source',
    };
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      Response.json(init?.method === 'POST' ? { context, results: [] } : { context }));
    const client = createPublicPersonalKnowledgeClient({
      mode: 'managed_cloud', apiUrl: 'https://vault.example', verifiedAccess: access, getToken: async () => token, fetch,
    });
    await expect(client.search('query')).rejects.toThrow('context owner does not match');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0].toString()).toBe('https://vault.example/api/personal-knowledge/context?project_code=one');
    context.owner_person_id = 'person';
    context.organization_id = 'other';
    await expect(client.search('query')).rejects.toThrow('context organization does not match');
    expect(fetch).toHaveBeenCalledTimes(2);
    context.organization_id = 'org';
    await expect(client.search('query')).resolves.toEqual({ context, results: [] });
    const writes = fetch.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(writes).toHaveLength(1);
    expect(writes[0][0].toString()).toBe('https://vault.example/api/personal-knowledge/search?project_code=one');
    token = 'changed';
    await expect(client.search('query')).rejects.toThrow('token changed after principal verification');
    expect(fetch).toHaveBeenCalledTimes(5);
  });
    await expect(client.search('query')).rejects.toThrow('context owner does not match');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0].toString()).toBe('https://vault.example/api/personal-knowledge/context?project_code=one');
    token = 'changed';
    await expect(client.search('query')).rejects.toThrow('token changed after principal verification');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('uses legacy memory only as a read supplement after successful canonical search', async () => {
    const searchLegacy = vi.fn(async () => { throw new Error('legacy unavailable'); });
    const canonical = { search: vi.fn().mockRejectedValueOnce(new Error('canonical unavailable'))
      .mockResolvedValueOnce({ results: [] }) };
    await expect(searchPersonalKgWithLegacy('query', {}, { canonical, searchLegacy }))
      .rejects.toThrow('canonical unavailable');
    expect(searchLegacy).not.toHaveBeenCalled();
    await expect(searchPersonalKgWithLegacy('query', {}, { canonical, searchLegacy }))
      .resolves.toEqual({ hits: [], notices: ['Legacy memory_candidates were not searched: legacy unavailable'] });
  });
});
