import assert from 'node:assert/strict';
import { describe, it, vi } from 'vitest';

import {
  createKnowledgeLookup,
  prepareKnowledgeAction,
  recordKnowledgeResult,
} from '../src/knowledge-continuation.js';
import {
  handleKnowledgeLookupToolCall,
  KNOWLEDGE_LOOKUP_ALLOWED_FIELD_ROOTS,
  validateKnowledgeLookupFields,
  type KnowledgeLookupDependencies,
} from '../src/knowledge-lookup.js';
import { buildKnowledgeOwnerAudit } from '../src/knowledge-owner-audit.js';
import { handleKnowledgeResolutionToolCall } from '../src/knowledge-resolution-tools.js';
import * as auditEvidence from '../src/knowledge-retrieval-evidence.js';
import { retrieveGraph, type GraphNode } from '../src/retrieval/engine.js';
import * as retrievalEvidence from '../src/retrieval/evidence.js';
import { GraphAPISource, type GraphEntity, type TokenProvider } from '../src/sources/graphapi-source.js';

function fakeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none' })}.${encode(payload)}.`;
}

const tokenProvider: TokenProvider = {
  getToken: async () => fakeJwt({ projectCodes: ['proj_alpha'] }),
  refresh: async () => {},
};

describe('person bio evidence capture (P2)', () => {
  it('captures non-empty payload.bio as person evidence across extraction, conversion, search, and owner audit', async () => {
    const payload = {
      name: 'Alice Tanaka',
      bio: 'Leads platform reliability across core services.',
    };

    for (const mod of [retrievalEvidence, auditEvidence]) {
      const extracted = mod.extractEntityEvidence(payload, 'person');
      assert.equal(extracted.bio, payload.bio);
      assert.deepEqual(mod.entityEvidenceFields('person', extracted), ['bio']);
    }

    const source = new GraphAPISource('http://fixture.invalid', tokenProvider, ['proj_alpha']);
    const converted = source.convertEntity({
      entity_id: 'person_alice',
      entity_type: 'person',
      project_code: 'proj_alpha',
      payload,
    });
    assert.equal(converted.type, 'person');
    assert.equal(converted.bio, payload.bio);
    assert.equal(converted.content, payload.bio);
    assert.equal(converted.retrieval_evidence?.bio, payload.bio);

    const getAudit = buildKnowledgeOwnerAudit('get_entity', { type: 'person', id: 'person_alice' }, '## Alice Tanaka', converted);
    assert.equal(getAudit?.retrieval?.sufficiency, 'needs_model_verification');
    assert.deepEqual(getAudit?.retrieval?.references, [{
      id: 'person_alice',
      entity_type: 'person',
      evidence_status: 'present',
      evidence_fields: ['bio'],
    }]);

    const searchResult = await retrieveGraph({
      query: 'Alice Tanaka',
      coverage: 'complete',
      nodes: [{ id: 'person_alice', entity_type: 'person', project_code: 'proj_alpha', payload }],
      edges: [],
      precomputedScores: new Map([['person_alice', 0.92]]),
    });
    assert.equal(searchResult.sufficiency, 'needs_model_verification');
    assert.equal(searchResult.candidates[0]?.evidence_status, 'present');
    assert.equal(searchResult.candidates[0]?.evidence.bio, payload.bio);

    const searchAudit = buildKnowledgeOwnerAudit(
      'search',
      { query: 'Alice Tanaka' },
      JSON.stringify({ status: 'ok', data: searchResult }),
    );
    assert.equal(searchAudit?.retrieval?.sufficiency, 'needs_model_verification');
    assert.deepEqual(searchAudit?.retrieval?.references, [{
      id: 'person_alice',
      entity_type: 'person',
      evidence_status: 'present',
      evidence_fields: ['bio'],
    }]);
  });

  it('treats blank bio as absent and falls back to contentFromPayload for person content', () => {
    const source = new GraphAPISource('http://fixture.invalid', tokenProvider, ['proj_alpha']);
    const withBlankBioOnly = source.convertEntity({
      entity_id: 'person_blank_bio',
      entity_type: 'person',
      payload: { name: 'Alice Tanaka', bio: '   ' },
    });
    assert.equal(withBlankBioOnly.type, 'person');
    assert.equal('bio' in withBlankBioOnly, false);
    assert.equal(withBlankBioOnly.content, '');

    const audit = buildKnowledgeOwnerAudit('get_entity', { type: 'person', id: 'person_blank_bio' }, '## Alice Tanaka', withBlankBioOnly);
    assert.equal(audit?.retrieval?.sufficiency, 'insufficient');
    assert.deepEqual(audit?.retrieval?.references[0], {
      id: 'person_blank_bio',
      entity_type: 'person',
      evidence_status: 'missing',
      evidence_fields: [],
    });

    const withFallbackDescription = source.convertEntity({
      entity_id: 'person_desc_fallback',
      entity_type: 'person',
      payload: { name: 'Alice Tanaka', bio: ' \t ', description: 'Operations lead' },
    });
    assert.equal(withFallbackDescription.content, 'Operations lead');
  });
});

describe('person structured profile evidence and non-person safety boundaries (P1)', () => {
  it('treats structured person profile attributes without body keys as present evidence in search and get_entity', async () => {
    const payload = {
      name: 'Alice Tanaka',
      display_name: 'Alice',
      org: 'Acme Corp',
      role: 'Engineering Lead',
      title: 'VP Engineering',
      department: 'Platform',
      projects: ['proj_alpha'],
      aliases: ['alice-t'],
    };

    const searchResult = await retrieveGraph({
      query: 'Alice Tanaka',
      coverage: 'complete',
      nodes: [{ id: 'person_alice', entity_type: 'person', project_code: 'proj_alpha', payload }],
      edges: [],
      precomputedScores: new Map([['person_alice', 0.95]]),
    });
    assert.equal(searchResult.sufficiency, 'needs_model_verification');
    assert.equal(searchResult.candidates[0]?.evidence_status, 'present');

    const searchAudit = buildKnowledgeOwnerAudit(
      'search',
      { query: 'Alice Tanaka' },
      JSON.stringify({ status: 'ok', data: searchResult }),
    );
    assert.equal(searchAudit?.retrieval?.sufficiency, 'needs_model_verification');
    assert.deepEqual(searchAudit?.retrieval?.references, [{
      id: 'person_alice',
      entity_type: 'person',
      evidence_status: 'present',
      evidence_fields: ['name', 'display_name', 'org', 'role', 'title', 'department', 'projects', 'aliases'],
    }]);

    // Enriched get_entity person whose org / project_memberships / raci_roles were resolved from edges/RACI.
    const source = new GraphAPISource('http://fixture.invalid', tokenProvider, ['proj_alpha']);
    const converted = source.convertEntity({
      entity_id: 'person_alice',
      entity_type: 'person',
      project_code: 'proj_alpha',
      payload: { name: 'Alice Tanaka' },
      membership: {
        status: 'resolved',
        org_ids: ['org_acme'],
        org_names: ['Acme Corp'],
        roles: [{ org_id: 'org_acme', org_name: 'Acme Corp', role: 'Advisor' }],
        evidence: [],
      },
      projectRoles: {
        status: 'resolved',
        memberships: [{
          project_id: 'proj_alpha_id',
          project_code: 'proj_alpha',
          project_name: 'Project Alpha',
          source_status: 'missing',
          evidence: {},
          evidence_status: 'missing',
        }],
        raci_roles: [{
          raci_id: 'raci_alpha_a',
          project_id: 'proj_alpha_id',
          project_code: 'proj_alpha',
          role_code: 'A',
          authority_scope: 'Architecture',
          source_status: 'missing',
          evidence: {},
          evidence_status: 'missing',
        }],
      },
    });

    const getAudit = buildKnowledgeOwnerAudit('get_entity', { type: 'person', id: 'person_alice' }, '## Alice Tanaka', converted);
    assert.equal(getAudit?.retrieval?.sufficiency, 'needs_model_verification');
    assert.deepEqual(getAudit?.retrieval?.references, [{
      id: 'person_alice',
      entity_type: 'person',
      evidence_status: 'present',
      evidence_fields: ['name', 'org', 'project_memberships', 'raci_roles', 'membership_roles'],
    }]);
  });

  it('keeps empty, nameless, and name-only person records missing', async () => {
    const cases: Array<{ id: string; payload: Record<string, unknown> }> = [
      { id: 'person_empty', payload: {} },
      { id: 'person_nameless', payload: { org: 'Acme Corp', role: 'Lead', title: 'Director', projects: ['proj_alpha'] } },
      { id: 'person_blank_name', payload: { name: '   ', org: 'Acme Corp', role: 'Lead' } },
      { id: 'person_name_only', payload: { name: 'Alice Tanaka' } },
      { id: 'person_blank_attrs', payload: { name: 'Alice Tanaka', org: '  ', role: '', aliases: ['  '], projects: [] } },
    ];

    const nodes: GraphNode[] = cases.map(({ id, payload }) => ({ id, entity_type: 'person', payload }));
    const searchResult = await retrieveGraph({
      query: 'person',
      coverage: 'complete',
      nodes,
      edges: [],
      precomputedScores: new Map(nodes.map((node) => [node.id, 0.8])),
    });
    assert.equal(searchResult.sufficiency, 'insufficient');
    for (const candidate of searchResult.candidates) {
      assert.equal(candidate.evidence_status, 'missing', candidate.id);
    }

    const searchAudit = buildKnowledgeOwnerAudit(
      'search',
      { query: 'person' },
      JSON.stringify({ status: 'ok', data: searchResult }),
    );
    assert.equal(searchAudit?.retrieval?.sufficiency, 'insufficient');
    for (const ref of searchAudit?.retrieval?.references ?? []) {
      assert.equal(ref.evidence_status, 'missing', ref.id);
      assert.deepEqual(ref.evidence_fields, [], ref.id);
    }

    const source = new GraphAPISource('http://fixture.invalid', tokenProvider, ['proj_alpha']);
    for (const { id, payload } of cases) {
      const converted = source.convertEntity({ entity_id: id, entity_type: 'person', payload });
      const getAudit = buildKnowledgeOwnerAudit('get_entity', { type: 'person', id }, '## person', converted);
      assert.equal(getAudit?.retrieval?.sufficiency, 'insufficient', id);
      assert.equal(getAudit?.retrieval?.references[0]?.evidence_status, 'missing', id);
      assert.deepEqual(getAudit?.retrieval?.references[0]?.evidence_fields, [], id);
    }
  });

  it('does not loosen body-evidence checks for non-person entity types', async () => {
    const nonPersonTypes = ['decision', 'document', 'org', 'project', 'glossary_term'] as const;
    const payload = {
      name: 'Release Policy',
      title: 'Release Policy',
      org: 'Acme Corp',
      role: 'Owner',
      bio: 'Should not satisfy non-person body evidence',
      aliases: ['policy-1'],
    };

    for (const entityType of nonPersonTypes) {
      for (const mod of [retrievalEvidence, auditEvidence]) {
        const extracted = mod.extractEntityEvidence(payload, entityType);
        assert.deepEqual(extracted, {}, entityType);
        assert.deepEqual(mod.entityEvidenceFields(entityType, extracted), [], entityType);
      }

      const searchResult = await retrieveGraph({
        query: 'Release Policy',
        coverage: 'complete',
        nodes: [{ id: `${entityType}_1`, entity_type: entityType, payload }],
        edges: [],
        precomputedScores: new Map([[`${entityType}_1`, 0.9]]),
      });
      assert.equal(searchResult.sufficiency, 'insufficient', entityType);
      assert.equal(searchResult.candidates[0]?.evidence_status, 'missing', entityType);

      const searchAudit = buildKnowledgeOwnerAudit(
        'search',
        { query: 'Release Policy' },
        JSON.stringify({ status: 'ok', data: searchResult }),
      );
      assert.equal(searchAudit?.retrieval?.sufficiency, 'insufficient', entityType);
      assert.equal(searchAudit?.retrieval?.references[0]?.evidence_status, 'missing', entityType);
      assert.deepEqual(searchAudit?.retrieval?.references[0]?.evidence_fields, [], entityType);

      const getAudit = buildKnowledgeOwnerAudit(
        'get_entity',
        { type: entityType, id: `${entityType}_1` },
        '## Entity',
        { id: `${entityType}_1`, type: entityType, ...payload, retrieval_evidence: {} },
      );
      assert.equal(getAudit?.retrieval?.sufficiency, 'insufficient', entityType);
      assert.equal(getAudit?.retrieval?.references[0]?.evidence_status, 'missing', entityType);
      assert.deepEqual(getAudit?.retrieval?.references[0]?.evidence_fields, [], entityType);
    }
  });
});

describe('knowledge lookup person projection, summary fallback, and safety boundaries (P3)', () => {
  const scope = { project_codes: ['proj_alpha'] };

  function makeDeps(entity: Record<string, unknown> | null, coverage: 'complete' | 'partial' | 'unknown' = 'complete'): KnowledgeLookupDependencies {
    return {
      search: vi.fn(async () => ({ status: 'ok', scope, data: { candidates: [], coverage: 'complete' } })),
      read: vi.fn(async () => ({ status: 'ok', scope, data: { entity, coverage } })),
      followRelation: vi.fn(async () => ({ status: 'ok', scope, data: { candidates: [], coverage: 'complete' } })),
      projectEntity: (raw) => ({
        body: {
          id: raw.id,
          graph_entity_id: raw.id,
          type: raw.entity_type,
          ...(raw.public_body as Record<string, unknown> | undefined),
        },
        entity_type: typeof raw.entity_type === 'string' ? raw.entity_type : undefined,
      }),
    };
  }

  it('allows public person structure roots while rejecting private or forbidden paths', () => {
    for (const root of [
      'bio',
      'department',
      'raci_roles',
      'project_memberships',
      'membership_roles',
      'sources',
      'aliases',
      'display_name',
    ]) {
      assert.equal(KNOWLEDGE_LOOKUP_ALLOWED_FIELD_ROOTS.has(root), true, root);
      assert.equal(validateKnowledgeLookupFields([root]).valid, true, root);
    }
    for (const rejected of ['payload.secret', 'retrieval_evidence.bio', 'filePath', 'email', 'secret']) {
      assert.equal(validateKnowledgeLookupFields([rejected]).valid, false, rejected);
    }
  });

  it('preserves person structure fields in publicProjection and drops unlisted private fields', async () => {
    const deps = makeDeps({
      id: 'person_alice',
      entity_type: 'person',
      public_body: {
        name: 'Alice Tanaka',
        display_name: 'Alice',
        department: 'Platform',
        bio: 'Leads reliability.',
        aliases: ['alice-t'],
        membership_roles: [{ org_id: 'org_acme', org_name: 'Acme Corp', role: 'Advisor' }],
        project_memberships: [{ project_id: 'proj_alpha_id', project_code: 'proj_alpha', project_name: 'Project Alpha' }],
        raci_roles: [{ raci_id: 'raci_alpha_a', project_code: 'proj_alpha', role_code: 'A', authority_scope: 'Architecture' }],
        sources: [{ kind: 'directory' }],
        email: 'private@example.invalid',
        internal_token: 'must-not-appear',
      },
    });

    const result = await handleKnowledgeLookupToolCall('brainbase_knowledge_lookup', {
      question: 'Aliceの担当とRACIを確認したい',
      target_hint: 'Alice Tanaka',
      required_fields: ['name', 'bio', 'department', 'raci_roles', 'project_memberships', 'membership_roles', 'sources', 'aliases', 'display_name'],
      next_action: { kind: 'read', entity_id: 'person_alice', entity_type: 'person' },
    }, deps);

    assert.equal(result?.status, 'ok');
    assert.equal(result?.data?.outcome, 'retrieved');
    assert.deepEqual(result?.data?.missing_fields, []);
    assert.equal(result?.data?.body?.bio, 'Leads reliability.');
    assert.equal(result?.data?.body?.department, 'Platform');
    assert.deepEqual(result?.data?.body?.raci_roles, [
      { raci_id: 'raci_alpha_a', project_code: 'proj_alpha', role_code: 'A', authority_scope: 'Architecture' },
    ]);
    assert.equal('email' in (result?.data?.body ?? {}), false);
    assert.equal('internal_token' in (result?.data?.body ?? {}), false);
  });

  it('satisfies content/summary/description lookup for a structured person and completes continuation as satisfied', async () => {
    const deps = makeDeps({
      id: 'person_alice',
      entity_type: 'person',
      public_body: {
        name: 'Alice Tanaka',
        org: 'Acme Corp',
        title: 'VP Engineering',
        role: 'Engineering Lead',
        project_memberships: [{ project_id: 'proj_alpha_id', project_code: 'proj_alpha' }],
        raci_roles: [{ raci_id: 'raci_alpha_a', project_code: 'proj_alpha', role_code: 'A', authority_scope: 'Architecture' }],
      },
    });

    const state0 = createKnowledgeLookup({ lookupId: 'lookup-person-1', question: 'Aliceの役割を確認したい', now: 100 });
    const readInput = {
      lookup_id: 'lookup-person-1',
      revision: 0,
      attempt_id: 'read-1',
      question: 'Aliceの役割を確認したい',
      target_hint: 'Alice Tanaka',
      required_fields: ['content', 'summary'],
      next_action: { kind: 'read', entity_id: 'person_alice', entity_type: 'person' },
    };
    const prepRead = prepareKnowledgeAction(state0, readInput, 'toolu-read-1', 110);
    assert.equal(prepRead.allowed, true);

    const readResult = await handleKnowledgeLookupToolCall('brainbase_knowledge_lookup', readInput, deps);
    assert.equal(readResult?.status, 'ok');
    assert.equal(readResult?.data?.outcome, 'retrieved');
    assert.deepEqual(readResult?.data?.missing_fields, []);
    assert.match(String(readResult?.data?.body?.content), /Alice Tanaka/);
    assert.match(String(readResult?.data?.body?.content), /Acme Corp/);
    assert.match(String(readResult?.data?.body?.content), /proj_alpha:A/);
    assert.equal(readResult?.data?.body?.summary, readResult?.data?.body?.content);
    assert.equal(readResult?.data?.references[0]?.evidence_fields.includes('content'), true);
    assert.equal(readResult?.data?.references[0]?.evidence_fields.includes('summary'), true);

    const state1 = recordKnowledgeResult(prepRead.state, readInput, readResult, 'toolu-read-1', 120);
    const finishInput = {
      lookup_id: 'lookup-person-1',
      revision: state1.revision,
      question: 'Aliceの役割を確認したい',
      target_hint: 'Alice Tanaka',
      required_fields: ['content', 'summary'],
      next_action: {
        kind: 'finish',
        assessment: 'sufficient',
        status: 'satisfied',
        reference_ids: ['person_alice'],
        field_evidence: [
          { field: 'content', reference_id: 'person_alice', attempt_id: 'read-1' },
          { field: 'summary', reference_id: 'person_alice', attempt_id: 'read-1' },
        ],
        unresolved_items: [],
        termination_reason: 'Retrieved structured person profile and RACI role',
      },
    };
    const prepFinish = prepareKnowledgeAction(state1, finishInput, 'toolu-finish-1', 130);
    assert.equal(prepFinish.allowed, true);

    const finishResult = await handleKnowledgeLookupToolCall('brainbase_knowledge_lookup', finishInput, deps);
    const state2 = recordKnowledgeResult(prepFinish.state, finishInput, finishResult, 'toolu-finish-1', 140);
    assert.equal(state2.status, 'satisfied');
    assert.equal(state2.termination_reason, 'Retrieved structured person profile and RACI role');
  });

  it('keeps decision/document empty body, minimal person, missing entity, and unretrieved non-text fields incomplete', async () => {
    // 1. Decision with empty body remains incomplete and cannot finish satisfied.
    const decisionDeps = makeDeps({
      id: 'decision_release_policy',
      entity_type: 'decision',
      public_body: { title: 'Release Policy' },
    });
    const state0 = createKnowledgeLookup({ lookupId: 'lookup-dec-1', question: '決定内容を確認したい', now: 100 });
    const decReadInput = {
      lookup_id: 'lookup-dec-1',
      revision: 0,
      attempt_id: 'read-dec-1',
      question: '決定内容を確認したい',
      target_hint: 'Release Policy',
      required_fields: ['content'],
      next_action: { kind: 'read', entity_id: 'decision_release_policy', entity_type: 'decision' },
    };
    const prepDecRead = prepareKnowledgeAction(state0, decReadInput, 'toolu-dec-read', 110);
    assert.equal(prepDecRead.allowed, true);
    const decRead = await handleKnowledgeLookupToolCall('brainbase_knowledge_lookup', decReadInput, decisionDeps);
    assert.equal(decRead?.data?.outcome, 'incomplete');
    assert.deepEqual(decRead?.data?.missing_fields, ['content']);

    const decState1 = recordKnowledgeResult(prepDecRead.state, decReadInput, decRead, 'toolu-dec-read', 120);
    const decFinishAttempt = prepareKnowledgeAction(decState1, {
      lookup_id: 'lookup-dec-1',
      revision: decState1.revision,
      question: '決定内容を確認したい',
      target_hint: 'Release Policy',
      required_fields: ['content'],
      next_action: {
        kind: 'finish',
        assessment: 'sufficient',
        status: 'satisfied',
        reference_ids: ['decision_release_policy'],
        field_evidence: [{ field: 'content', reference_id: 'decision_release_policy', attempt_id: 'read-dec-1' }],
        unresolved_items: [],
        termination_reason: 'Attempted to satisfy without body',
      },
    }, 'toolu-dec-finish', 130);
    assert.equal(decFinishAttempt.allowed, false);
    assert.equal(decFinishAttempt.reason, 'required_field_not_retrieved');

    // 2. Document with empty body remains incomplete.
    const docRead = await handleKnowledgeLookupToolCall('brainbase_knowledge_lookup', {
      question: '文書内容を確認したい',
      target_hint: 'Spec',
      required_fields: ['content'],
      next_action: { kind: 'read', entity_id: 'doc_spec', entity_type: 'document' },
    }, makeDeps({ id: 'doc_spec', entity_type: 'document', public_body: { title: 'Spec' } }));
    assert.equal(docRead?.data?.outcome, 'incomplete');
    assert.deepEqual(docRead?.data?.missing_fields, ['content']);

    // 3. Minimal person (name only, no profile attributes or bio) remains incomplete.
    const minimalPersonRead = await handleKnowledgeLookupToolCall('brainbase_knowledge_lookup', {
      question: 'Aliceの内容を確認したい',
      target_hint: 'Alice Tanaka',
      required_fields: ['content'],
      next_action: { kind: 'read', entity_id: 'person_minimal', entity_type: 'person' },
    }, makeDeps({ id: 'person_minimal', entity_type: 'person', public_body: { name: 'Alice Tanaka' } }));
    assert.equal(minimalPersonRead?.data?.outcome, 'incomplete');
    assert.deepEqual(minimalPersonRead?.data?.missing_fields, ['content']);

    // 4. Structured person still reports incomplete when an actually absent non-text field is required.
    const absentFieldRead = await handleKnowledgeLookupToolCall('brainbase_knowledge_lookup', {
      question: 'AliceのRACIを確認したい',
      target_hint: 'Alice Tanaka',
      required_fields: ['raci_roles'],
      next_action: { kind: 'read', entity_id: 'person_alice', entity_type: 'person' },
    }, makeDeps({ id: 'person_alice', entity_type: 'person', public_body: { name: 'Alice Tanaka', org: 'Acme Corp', role: 'Lead' } }));
    assert.equal(absentFieldRead?.data?.outcome, 'incomplete');
    assert.deepEqual(absentFieldRead?.data?.missing_fields, ['raci_roles']);

    // 5. Missing entity stays empty/incomplete.
    const missingRead = await handleKnowledgeLookupToolCall('brainbase_knowledge_lookup', {
      question: '不在人物の確認',
      target_hint: 'Unknown',
      required_fields: ['content'],
      next_action: { kind: 'read', entity_id: 'person_unknown', entity_type: 'person' },
    }, makeDeps(null, 'complete'));
    assert.equal(missingRead?.data?.outcome, 'empty');
    assert.deepEqual(missingRead?.data?.missing_fields, ['content']);
  });

  it('resolves member_of org affiliation during knowledge_lookup person read through knowledge-resolution-tools', async () => {
    const personRow: GraphEntity & { id: string } = {
      id: 'person_alice',
      entity_id: 'person_alice',
      entity_type: 'person',
      project_code: 'proj_alpha',
      payload: { name: 'Alice Tanaka', role: 'Engineering Lead' },
    };
    const orgRow = {
      id: 'org_acme',
      entity_id: 'org_acme',
      entity_type: 'org',
      project_code: 'proj_alpha',
      payload: { name: 'Acme Corp' },
    };
    const edgeRow = {
      id: 'edge_alice_acme',
      from_id: 'person_alice',
      to_id: 'org_acme',
      rel_type: 'member_of',
      lifecycle_status: 'active',
      payload: { role: 'Principal Advisor' },
    };

    const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_lookup', {
      question: 'Aliceの所属と役割を確認したい',
      target_hint: 'Alice Tanaka',
      required_fields: ['content', 'org', 'membership_roles'],
      next_action: { kind: 'read', entity_id: 'person_alice', entity_type: 'person' },
    }, {
      apiUrl: 'http://brainbase.test',
      configuredProjectCodes: ['proj_alpha'],
      tokenManager: { getToken: async () => fakeJwt({ projectCodes: ['proj_alpha'] }) },
      fetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith('/edges')) {
          return Response.json({ records: [edgeRow] });
        }
        if (url.searchParams.get('ids') === 'person_alice') {
          return Response.json({ records: [personRow] });
        }
        if (url.searchParams.get('type') === 'org') {
          return Response.json({ records: [orgRow] });
        }
        return Response.json({ records: [] });
      },
    });

    assert.equal(result?.status, 'ok');
    const data = result?.data as {
      outcome: string;
      missing_fields: string[];
      body: Record<string, unknown>;
    };
    assert.equal(data.outcome, 'retrieved');
    assert.deepEqual(data.missing_fields, []);
    assert.equal(data.body.org, 'Acme Corp');
    assert.deepEqual(data.body.membership_roles, [{ org_id: 'org_acme', org_name: 'Acme Corp', role: 'Principal Advisor' }]);
    assert.match(String(data.body.content), /Alice Tanaka/);
    assert.match(String(data.body.content), /Acme Corp/);
  });
});
