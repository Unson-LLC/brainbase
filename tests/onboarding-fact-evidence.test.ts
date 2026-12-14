import assert from 'node:assert/strict';
import { describe, it, vi } from 'vitest';

import { buildKnowledgeOwnerAudit } from '../src/knowledge-owner-audit.js';
import * as auditEvidence from '../src/knowledge-retrieval-evidence.js';
import * as retrievalEvidence from '../src/retrieval/evidence.js';
import { retrieveGraph } from '../src/retrieval/engine.js';
import { GraphAPISource, type GraphEntity } from '../src/sources/graphapi-source.js';
import { retrieveGraphEntityWithMembership } from '../src/tools/graph-retrieval.js';
import { membershipEvidence, readSourceReference, sourceStatus } from '../src/retrieval/source-reference.js';

// BB-241: onboarding promotion writes its body to `fact`. Reading `fact` as body
// must not change whether the row has a source. Two independent axes:
//   body   (evidence_status): does a body field hold a non-blank string?
//   source (source_status):   does source / source_path / source_pointer / provenance / source_refs hold a value?
// Onboarding's own `evidence_ids` / `evidence_ref` / `source_event_ids` are not source fields today,
// so an onboarding row keeps source_status "missing" after this change.

type BodyCase = { name: string; body: Record<string, unknown>; status: 'present' | 'missing'; fields: string[] };
type SourceCase = { name: string; source: Record<string, unknown>; status: 'present' | 'missing' };

const BODY_CASES: BodyCase[] = [
  { name: 'no body field', body: {}, status: 'missing', fields: [] },
  { name: 'empty fact', body: { fact: '' }, status: 'missing', fields: [] },
  { name: 'whitespace-only fact', body: { fact: ' \n\t　' }, status: 'missing', fields: [] },
  { name: 'non-string fact', body: { fact: 42 }, status: 'missing', fields: [] },
  { name: 'fact', body: { fact: '責任者: 山田' }, status: 'present', fields: ['fact'] },
  { name: 'content (legacy)', body: { content: '本文' }, status: 'present', fields: ['content'] },
  { name: 'statement (legacy)', body: { statement: '判断' }, status: 'present', fields: ['statement'] },
  { name: 'statement and fact', body: { statement: '判断', fact: '事実' }, status: 'present', fields: ['statement', 'fact'] },
  { name: 'blank content and fact', body: { content: '  ', fact: '事実' }, status: 'present', fields: ['fact'] },
];

const SOURCE_CASES: SourceCase[] = [
  { name: 'no source', source: {}, status: 'missing' },
  {
    name: 'onboarding evidence ids only',
    source: { evidence_ids: ['ev-1'], evidence_ref: 'ev-1', source_event_ids: ['run-1:source_sha256:abc'] },
    status: 'missing',
  },
  { name: 'source_pointer', source: { source_pointer: 'docs/decision.md' }, status: 'present' },
  { name: 'provenance', source: { provenance: { commit: 'abc' } }, status: 'present' },
];

const MATRIX = BODY_CASES.flatMap(body => SOURCE_CASES.map(source => ({ body, source })));

function onboardingPayload(body: Record<string, unknown>, source: Record<string, unknown>) {
  return {
    observation_class: 'observed',
    source_id: 'src-1',
    content_hash: 'sha256:0',
    derived_from_candidate_id: 'onb_cand_0123',
    ...body,
    ...source,
  };
}

describe('BB-241 body × source state table', () => {
  for (const { body, source } of MATRIX) {
    it(`body=${body.name} / source=${source.name}`, () => {
      const payload = onboardingPayload(body.body, source.source);

      for (const module of [auditEvidence, retrievalEvidence]) {
        assert.deepEqual(module.bodyEvidenceFields(module.extractEvidence(payload)), body.fields);
      }

      const audit = buildKnowledgeOwnerAudit('get_entity', { type: 'person', id: 'onb_onb_cand_0123' }, '## person', {
        id: 'onb_onb_cand_0123',
        entity_type: 'person',
        retrieval_evidence: retrievalEvidence.extractEvidence(payload),
      });
      assert.equal(audit?.retrieval?.references[0]?.evidence_status, body.status);
      assert.deepEqual(audit?.retrieval?.references[0]?.evidence_fields, body.fields);
      assert.equal(audit?.retrieval?.sufficiency, body.status === 'present' ? 'needs_model_verification' : 'insufficient');

      assert.equal(sourceStatus(readSourceReference(payload)), source.status);

      const membership = membershipEvidence({ org_id: 'org-1', org_name: 'Org', payload });
      assert.equal(membership.evidence_status, body.status);
      assert.equal(membership.source_status, source.status);
    });
  }

  it('search reports the same body status and never resolves a source pointer', async () => {
    const nodes = MATRIX.map(({ body, source }, index) => ({
      id: `n${index}`,
      entity_type: 'person',
      payload: { name: `row ${index}`, ...onboardingPayload(body.body, source.source) },
    }));
    const result = await retrieveGraph({
      query: 'onboarding',
      nodes: [{ id: 'seed', entity_type: 'project', payload: { name: 'Seed' } }, ...nodes],
      edges: nodes.map(node => ({ id: `e-${node.id}`, from_id: 'seed', to_id: node.id, rel_type: 'rel', payload: {} })),
      embed: async () => {
        throw new Error('plan retrieval must not call semantic embedding');
      },
      plan: { seed_ids: ['seed'], steps: [{ relation: 'rel', direction: 'outgoing' }] },
      top_k: MATRIX.length,
      coverage: 'complete',
    });
    MATRIX.forEach(({ body }, index) => {
      const candidate = result.candidates.find(item => item.id === `n${index}`);
      assert.ok(candidate, `n${index}`);
      assert.equal(candidate.evidence_status, body.status, `n${index} ${body.name}`);
      assert.equal(candidate.missing_evidence.includes('fact'), !body.fields.includes('fact'));
      assert.equal(candidate.source_pointer_resolved, false);
    });
  });
});

// main line only: the exact get_entity read (retrieveGraphEntityWithMembership) feeds
// GraphAPISource.convertEntity and then the get_entity owner audit.
describe('BB-241 exact get_entity read on the 0.52.x line', () => {
  const personId = 'onb_onb_cand_0123';
  const org = { id: 'org_fixture', entity_type: 'org', project_code: 'p', payload: { name: 'Fixture Org' } };

  function deps(personPayload: Record<string, unknown>, edgePayload: Record<string, unknown>) {
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/edges')) {
        return Response.json({ records: [{ from_id: personId, to_id: org.id, rel_type: 'member_of', payload: edgePayload }] });
      }
      if (url.searchParams.get('ids')) {
        return Response.json({ records: [{ id: personId, entity_type: 'person', project_code: 'p', payload: personPayload }] });
      }
      return Response.json({ records: [org] });
    });
    return {
      apiUrl: 'https://fixture.invalid',
      configuredProjectCodes: ['p'],
      tokenManager: { getToken: async () => `x.${Buffer.from(JSON.stringify({ projectCodes: ['p'] })).toString('base64url')}.x` },
      fetch: request,
    };
  }

  for (const { body, source } of MATRIX) {
    it(`body=${body.name} / source=${source.name}`, async () => {
      const payload = { name: '山田', ...onboardingPayload(body.body, source.source) };
      const fixture = deps(payload, onboardingPayload(body.body, source.source));
      const result = await retrieveGraphEntityWithMembership({ type: 'person', id: personId, project: 'p' }, fixture);
      assert.equal(result.status, 'ok');
      const entity = (result.data as { entity: GraphEntity & { id: string } }).entity;
      assert.equal(entity.id, personId);

      const converted = new GraphAPISource(fixture.apiUrl, fixture.tokenManager)
        .convertEntity({ ...entity, entity_id: entity.id }) as Record<string, unknown>;
      const audit = buildKnowledgeOwnerAudit('get_entity', { type: 'person', id: personId }, '## person', {
        id: personId, entity_type: 'person', retrieval_evidence: converted.retrieval_evidence,
      });
      assert.equal(audit?.retrieval?.references[0]?.evidence_status, body.status);
      assert.deepEqual(audit?.retrieval?.references[0]?.evidence_fields, body.fields);

      const [membership] = entity.membership?.evidence ?? [];
      assert.ok(membership);
      assert.equal(membership.evidence_status, body.status);
      assert.equal(membership.source_status, source.status);
    });
  }
});
