import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertPersonalKgCandidateScope,
  isPersonalKgCandidateInScope,
  requirePersonalKgIdentity,
} from '../src/personal-kg-identity.js';
import {
  encodePersonalKnowledgeContextHeader,
  PERSONAL_KNOWLEDGE_CONTEXT_HEADER,
  type PersonalKnowledgeContext,
} from '../src/personal-knowledge.js';
import { callBrainbaseTool } from '../src/server.js';

const context: PersonalKnowledgeContext = {
  contract_version: 1,
  scope: 'personal_owned',
  owner_person_id: 'person-1',
  organization_id: null,
  source_id: 'source-1',
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Personal Knowledge MCP runtime', () => {
  it('reads the same local store across tools and repeated registration', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'personal-knowledge-mcp-'));
    vi.stubEnv('BRAINBASE_PERSONAL_OS_DIR', dir);
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'local');
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_CONTEXT', encodePersonalKnowledgeContextHeader(context));
    const event = { event_id: 'event-1', body: 'Decision memo' };

    try {
      const register = () => callBrainbaseTool('personal_knowledge_register', { event });
      expect(await callBrainbaseTool('personal_knowledge_context')).toEqual({ context });
      const receipt = await register();
      expect(receipt).toMatchObject({ context, event });
      expect(await register()).toEqual(receipt);
      expect(await callBrainbaseTool('personal_knowledge_search', { query: 'Decision' })).toMatchObject({
        context,
        results: [event],
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('sends one managed POST with the verified context', async () => {
    const managed: PersonalKnowledgeContext = { ...context, scope: 'organization_private', organization_id: 'org-1' };
    const header = encodePersonalKnowledgeContextHeader(managed);
    configureManaged(header);
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      expect(headers.get('Authorization')).toBe('Bearer test-token');
      expect(init.redirect).toBe('error');
      if (init.method === 'GET') {
        expect(url).toBe('https://knowledge.example/api/personal-knowledge/context');
        return Response.json({ context: managed });
      }
      expect(url).toBe('https://knowledge.example/api/personal-knowledge/search');
      expect(headers.get(PERSONAL_KNOWLEDGE_CONTEXT_HEADER)).toBe(header);
      expect(JSON.parse(String(init.body))).toEqual({ query: 'Decision', limit: 2 });
      return Response.json({ context: managed, results: [] });
    });
    vi.stubGlobal('fetch', fetch);

    expect(await callBrainbaseTool('personal_knowledge_search', { query: 'Decision', limit: 2 })).toEqual({
      context: managed,
      results: [],
    });
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'POST']);
  });

  it('reconciles live legacy candidates against verified managed readback', async () => {
    const managed: PersonalKnowledgeContext = { ...context, scope: 'organization_private', organization_id: 'org-1' };
    configureManaged(encodePersonalKnowledgeContextHeader(managed));
    const canonical = { event_id: 'canonical-event', body: 'Canonical decision' };
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => Response.json(
      init.method === 'GET' ? { context: managed } : { context: managed, results: [canonical] },
    )));
    const legacy = {
      id: 'legacy-only',
      body: 'Legacy decision',
      owner_person_id: managed.owner_person_id,
      organization_id: managed.organization_id!,
      semantic_state: 'active',
      visibility: 'private',
      promotion_status: 'candidate',
      redaction_status: 'none',
    };
    const hasCanonicalEvent = vi.fn(async (eventId: string, readbackContext: PersonalKnowledgeContext) => {
      expect(readbackContext).toEqual(managed);
      return eventId === 'withdrawn-canonical-event';
    });
    const options = { legacyPersonalKnowledge: {
      search: vi.fn(async () => [
        { ...legacy, id: 'canonical-event' },
        { ...legacy, id: 'reverse-linked' },
        { ...legacy, id: 'withdrawn', linkedEventIds: ['withdrawn-canonical-event'] },
        { ...legacy, id: 'other-tenant', organization_id: 'org-other' },
        { ...legacy, id: 'expired', expires_at: '2020-01-01' },
        { ...legacy, id: 'redacted', redaction_status: 'redacted' },
        legacy,
        legacy,
      ]),
      linkedCandidateIds: () => ['reverse-linked'],
      hasCanonicalEvent,
    } };

    expect(await callBrainbaseTool('personal_knowledge_search', { query: 'decision', limit: 3 }, options)).toMatchObject({
      context: managed,
      results: [canonical],
      legacy_results: [{ id: 'legacy-only', body: legacy.body }],
    });
    expect(options.legacyPersonalKnowledge.search).toHaveBeenCalledWith({ query: 'decision', limit: 3, context: managed });
    expect(hasCanonicalEvent.mock.calls.map(([id]) => id)).toEqual(['withdrawn', 'withdrawn-canonical-event', 'legacy-only']);
    hasCanonicalEvent.mockRejectedValueOnce(new Error('Canonical lookup failed'));
    await expect(callBrainbaseTool('personal_knowledge_search', { query: 'decision', limit: 3 }, options))
      .rejects.toThrow('Canonical lookup failed');
  });

  it.each([
    { owner_person_id: 'another-person' },
    { organization_id: 'another-org' },
  ])('rejects a mismatched managed context before registration (%j)', async (mismatch) => {
    const managed: PersonalKnowledgeContext = { ...context, scope: 'organization_private', organization_id: 'org-1' };
    configureManaged(encodePersonalKnowledgeContextHeader(managed));
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({
      context: { ...managed, ...mismatch },
    }));
    vi.stubGlobal('fetch', fetch);

    await expect(callBrainbaseTool('personal_knowledge_register', {
      event: { event_id: 'event-1', body: 'Decision memo' },
    })).rejects.toThrow(/mismatch/);
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET']);
  });
});

function configureManaged(encodedContext: string): void {
  vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'managed_cloud');
  vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_CONTEXT', encodedContext);
  vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_API_URL', 'https://knowledge.example');
  vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_TOKEN', 'test-token');
}

describe('Personal KG candidate scope', () => {
  const canonicalize = (personId: string) => personId === 'alias-1' ? 'person-1' : personId;
  const access = { person_id: ' alias-1 ', actor_id: 'person-1', org_ids: [' org-1 '] };
  const candidate = { owner_person_id: 'person-1', actor_person_id: 'person-1', organization_id: 'org-1' };

  it('canonicalizes aliases and accepts a candidate in the explicit scope', () => {
    expect(requirePersonalKgIdentity(access, canonicalize)).toMatchObject({
      sub: 'person-1',
      owner_person_id: 'person-1',
      actor_person_id: 'person-1',
      organization_id: 'org-1',
      org_ids: ['org-1'],
    });
    expect(assertPersonalKgCandidateScope(candidate, access, canonicalize, { requireActorMatch: true })).toBe(candidate);
  });

  it.each([
    [{ ...access, actor_id: undefined }, 'actor_person_id_required'],
    [{ ...access, org_ids: ['org-1', 'org-2'] }, 'organization_id_required'],
    [{ ...access, actor_id: 'person-2', receipt_id: 'receipt-1' }, 'verified_delegation_required'],
  ])('rejects incomplete or delegated access (%j)', (input, reason) => {
    expect(() => requirePersonalKgIdentity(input, canonicalize)).toThrow(reason);
  });

  it.each([
    [{ ...candidate, owner_person_id: 'person-2' }, 'owner_mismatch'],
    [{ ...candidate, actor_person_id: 'person-2' }, 'actor_mismatch'],
    [{ ...candidate, organization_id: 'org-2' }, 'organization_mismatch'],
    [{ ...candidate, organization_id: undefined }, 'organization_missing'],
  ])('rejects a candidate outside the required scope (%j)', (input, reason) => {
    expect(() => assertPersonalKgCandidateScope(input, access, canonicalize, { requireActorMatch: true })).toThrow(reason);
  });

  it('excludes candidates with ambiguous organization membership', () => {
    expect(isPersonalKgCandidateInScope({
      owner_person_id: 'person-1',
      org_ids: ['org-1', 'org-2'],
    }, access, canonicalize)).toBe(false);
  });
});
