import { describe, expect, it } from 'vitest';
import {
  CATALOG_SUBJECT_TYPES,
  CandidateRedactionRequiredError,
  PromotionGateService,
  resolveGraphWriteType,
} from '../src/promotion-gate-service.js';

type Candidate = Record<string, any>;

function createRepository(seed: Candidate[] = []) {
  const records = new Map<string, Candidate>(seed.map((record) => [record.id, { ...record }]));
  const calls = {
    create: [] as Candidate[],
    transition: [] as Array<{ id: string; status: string; meta: Candidate }>,
    scanBlocks: [] as Candidate[],
    promoted: [] as Array<{ id: string; entityId: string }>,
    audits: [] as Candidate[],
    redactions: [] as Array<{ id: string; status: string; body: string }>,
  };

  const repository = {
    recordScanBlock(entry: Candidate) {
      calls.scanBlocks.push(entry);
    },
    create(draft: Candidate) {
      calls.create.push(draft);
      const candidate: Candidate = {
        id: `candidate-${records.size + 1}`,
        promotion_status: 'draft',
        redaction_status: 'none',
        ...draft,
      };
      records.set(candidate.id, candidate);
      return candidate;
    },
    transition(id: string, status: string, meta: Candidate) {
      calls.transition.push({ id, status, meta });
      const current = records.get(id);
      if (!current) throw new Error(`missing candidate: ${id}`);
      const updated = { ...current, promotion_status: status };
      records.set(id, updated);
      return updated;
    },
    findById(id: string) {
      return records.get(id) ?? null;
    },
    setPromotedGraphEntity(id: string, entityId: string) {
      calls.promoted.push({ id, entityId });
      const current = records.get(id);
      if (!current) throw new Error(`missing candidate: ${id}`);
      const updated = { ...current, promoted_graph_entity_id: entityId };
      records.set(id, updated);
      return updated;
    },
    setRedaction(id: string, status: string, body: string) {
      calls.redactions.push({ id, status, body });
      const current = records.get(id);
      if (!current) throw new Error(`missing candidate: ${id}`);
      const updated = { ...current, redaction_status: status, body };
      records.set(id, updated);
      return updated;
    },
    recordAudit(entry: Candidate) {
      calls.audits.push(entry);
    },
    list(filter?: Candidate) {
      return [...records.values()].filter((record) => !filter || record.owner_person_id === filter.owner_person_id);
    },
    listAudit(candidateId: string) {
      return calls.audits.filter((entry) => entry.candidate_id === candidateId);
    },
    listScanBlocks() {
      return calls.scanBlocks;
    },
  };

  return { repository, calls, records };
}

function createGraphWriter() {
  const writes: Array<{ payload: Candidate; options: Candidate }> = [];
  let sequence = 0;
  const graphWriter = {
    createEntity(payload: Candidate, options: Candidate) {
      writes.push({ payload, options });
      sequence += 1;
      return Promise.resolve({ id: `entity-${sequence}` });
    },
  };
  return { graphWriter, writes };
}

function candidateFixture(overrides: Candidate = {}): Candidate {
  return {
    id: 'candidate-1',
    body: 'Cloud delivery principle',
    recommended_subject_type: 'philosophy',
    redaction_status: 'none',
    promotion_status: 'approved',
    owner_person_id: 'owner-1',
    visibility: 'private',
    sensitivity: 'internal',
    role_min: 'member',
    agency_level: 'suggest',
    org_ids: ['org-1'],
    project_ids: ['project-1'],
    team_id: 'team-1',
    ...overrides,
  };
}

const approver = { actor_person_id: 'approver-1' };

describe('promotion gate service boundaries', () => {
  describe('resolveGraphWriteType', () => {
    it('keeps a current subject type and returns an empty payload', () => {
      expect(resolveGraphWriteType('person')).toEqual({ type: 'person', payload: {} });
    });

    it('maps retired write types onto their replacement with provenance', () => {
      expect(resolveGraphWriteType('customer')).toEqual({
        type: 'org',
        payload: {
          orgType: 'customer',
          lifecycle_stage: 'customer',
          adr024_requested_type: 'customer',
        },
      });
      expect(resolveGraphWriteType('partner')).toEqual({
        type: 'org',
        payload: {
          orgType: 'partner',
          lifecycle_stage: 'partner',
          adr024_requested_type: 'partner',
        },
      });
      expect(resolveGraphWriteType('frame')).toEqual({
        type: 'philosophy',
        payload: {
          philosophy_scope: 'project',
          adr024_requested_type: 'frame',
        },
      });
    });

    it('does not mutate the shared retired mapping between calls', () => {
      const first = resolveGraphWriteType('customer');
      first.payload.orgType = 'changed';
      expect(resolveGraphWriteType('customer').payload.orgType).toBe('customer');
    });
  });

  describe('constructor', () => {
    it('requires a candidate repository', () => {
      expect(() => Reflect.construct(PromotionGateService, [])).toThrow(TypeError);
      expect(() => Reflect.construct(PromotionGateService, [{}])).toThrow('requires a candidate repository');
    });

    it('defaults optional collaborators to safe empty values', () => {
      const { repository } = createRepository();
      const service = new PromotionGateService({ repository });
      expect(service.graphWriter).toBeNull();
      expect(service.autoPromotePolicies).toEqual([]);
    });
  });

  describe('CATALOG_SUBJECT_TYPES', () => {
    it('accepts catalog subject types and excludes unknown types', () => {
      expect(CATALOG_SUBJECT_TYPES.has('person')).toBe(true);
      expect(CATALOG_SUBJECT_TYPES.has('organization')).toBe(false);
      expect(CATALOG_SUBJECT_TYPES.has('unknown')).toBe(false);
    });
  });

  describe('createCandidate', () => {
    it('blocks content with a scanner block finding and records the scan block', async () => {
      const { repository, calls } = createRepository();
      const service = new PromotionGateService({ repository });
      const result = await service.createCandidate({
        body: 'api key sk-abcdefghijklmnopqrstuvwx',
        owner_person_id: 'owner-1',
        organization_id: 'org-1',
        source_system: 'chat',
        source_event_ids: ['event-1', 'event-2'],
        actor_person_id: 'actor-1',
      });

      expect(result).toEqual({
        blocked: true,
        findings: [{ kind: 'block', name: 'openai_api_key', count: 1 }],
      });
      expect(calls.scanBlocks).toEqual([{
        owner_person_id: 'owner-1',
        organization_id: 'org-1',
        source_system: 'chat',
        source_event_id: 'event-1',
        actor_person_id: 'actor-1',
        findings: [{ kind: 'block', name: 'openai_api_key', count: 1 }],
      }]);
      expect(calls.create).toEqual([]);
    });

    it('uses the first org id and unknown event id when the draft omits them', async () => {
      const { repository, calls } = createRepository();
      const service = new PromotionGateService({ repository });
      await service.createCandidate({
        body: 'password="hunter2"',
        owner_person_id: 'owner-1',
        org_ids: ['org-first', 'org-second'],
        source_system: 'import',
      });

      expect(calls.scanBlocks[0]).toMatchObject({
        organization_id: 'org-first',
        source_event_id: 'unknown',
      });
      expect(calls.create).toEqual([]);
    });

    it('marks review findings as needing redaction and skips auto-promotion policies', async () => {
      const { repository, calls } = createRepository();
      let policyCalls = 0;
      const service = new PromotionGateService({
        repository,
        autoPromotePolicies: [{
          name: 'never-run',
          applies() {
            policyCalls += 1;
            return { applies: true, reason: 'should not be read' };
          },
        }],
      });
      const result = await service.createCandidate({
        body: 'contact owner@example.test',
        owner_person_id: 'owner-1',
      });

      expect(result.blocked).toBe(false);
      expect(result.auto).toBe(false);
      expect(result.candidate.redaction_status).toBe('needs_redaction');
      expect(policyCalls).toBe(0);
      expect(calls.transition).toEqual([]);
    });

    it('keeps an already redacted draft redacted', async () => {
      const { repository } = createRepository();
      const service = new PromotionGateService({ repository });
      const result = await service.createCandidate({
        body: 'contact owner@example.test',
        owner_person_id: 'owner-1',
        redaction_status: 'redacted',
      });

      expect(result.blocked).toBe(false);
      expect(result.candidate.redaction_status).toBe('redacted');
    });

    it('bypasses scanning only when skipScan is explicitly requested', async () => {
      const { repository, calls } = createRepository();
      const service = new PromotionGateService({ repository });
      const result = await service.createCandidate({
        body: 'sk-abcdefghijklmnopqrstuvwx',
        owner_person_id: 'owner-1',
      }, { skipScan: true });

      expect(result.blocked).toBe(false);
      expect(result.auto).toBe(false);
      expect(result.candidate.body).toBe('sk-abcdefghijklmnopqrstuvwx');
      expect(calls.scanBlocks).toEqual([]);
    });

    it('auto-promotes through a matching policy and records all side effects', async () => {
      const { repository, calls } = createRepository();
      const { graphWriter, writes } = createGraphWriter();
      const recordedOwners: string[] = [];
      const buildInputs: Candidate[] = [];
      const policy = {
        name: 'auto-policy',
        applies(candidate: Candidate) {
          return candidate.owner_person_id === 'owner-1'
            ? { applies: true, reason: 'trusted-owner' }
            : { applies: false, reason: 'untrusted-owner' };
        },
        targetSubjectType() {
          return 'decision';
        },
        buildGraphPayload(candidate: Candidate) {
          buildInputs.push(candidate);
          return { text: candidate.body };
        },
        recordPromote(ownerId: string) {
          recordedOwners.push(ownerId);
        },
      };
      const service = new PromotionGateService({
        repository,
        graphWriter,
        autoPromotePolicies: [policy],
      });

      const result = await service.createCandidate({
        body: 'Prefer written decisions',
        recommended_subject_type: 'philosophy',
        owner_person_id: 'owner-1',
        visibility: 'team',
        team_id: 'team-1',
      });

      expect(result.blocked).toBe(false);
      expect(result.auto).toBe(true);
      expect(result.policy).toBe('auto-policy');
      expect(result.graphEntity).toEqual({ id: 'entity-1' });
      expect(result.candidate).toMatchObject({
        promotion_status: 'promoted_to_graph',
        promoted_graph_entity_id: 'entity-1',
      });
      expect(calls.transition.map((entry) => entry.status)).toEqual([
        'pending_approval',
        'approved',
        'promoted_to_graph',
      ]);
      expect(calls.transition[0].meta).toEqual({
        actor_person_id: 'system:auto-promote',
        decision_owner_person_id: 'owner-1',
        decision_reason: 'auto-promote policy:auto-policy:trusted-owner',
      });
      expect(calls.transition[1].meta.decision_reason).toBe('auto-approved');
      expect(calls.transition[2].meta.decision_reason).toBe('auto-promoted');
      expect(buildInputs).toHaveLength(1);
      expect(buildInputs[0].promotion_status).toBe('approved');
      expect(writes).toHaveLength(1);
      expect(writes[0].payload).toMatchObject({
        type: 'decision',
        payload: { text: 'Prefer written decisions' },
        visibility: 'team',
        team_id: 'team-1',
      });
      expect(writes[0].options).toEqual({ derived_from_candidate_id: result.candidate.id });
      expect(calls.promoted).toEqual([{ id: result.candidate.id, entityId: 'entity-1' }]);
      expect(recordedOwners).toEqual(['owner-1']);
    });

    it('leaves a candidate un-promoted when every policy declines', async () => {
      const { repository, calls } = createRepository();
      const service = new PromotionGateService({
        repository,
        autoPromotePolicies: [{
          name: 'declining',
          applies() {
            return { applies: false, reason: 'not-eligible' };
          },
        }],
      });

      const result = await service.createCandidate({
        body: 'Keep as candidate',
        owner_person_id: 'owner-1',
      });

      expect(result.auto).toBe(false);
      expect(result.candidate.promotion_status).toBe('draft');
      expect(calls.transition).toEqual([]);
      expect(calls.promoted).toEqual([]);
    });
  });

  describe('approveCandidate', () => {
    it('throws when the candidate does not exist', async () => {
      const { repository } = createRepository();
      const service = new PromotionGateService({ repository });
      await expect(service.approveCandidate('missing', approver)).rejects.toThrow('candidate not found: missing');
    });

    it('refuses to approve a candidate that still needs redaction', async () => {
      const { repository, calls } = createRepository([
        candidateFixture({ redaction_status: 'needs_redaction' }),
      ]);
      const service = new PromotionGateService({ repository });

      await expect(service.approveCandidate('candidate-1', approver)).rejects.toMatchObject({
        name: 'CandidateRedactionRequiredError',
        code: 'candidate_redaction_required',
        statusCode: 409,
        message: 'candidate requires redaction before promotion: candidate-1',
      });
      expect(calls.transition).toEqual([]);
      expect(calls.promoted).toEqual([]);
    });

    it('rejects the candidate when no catalog mapping exists', async () => {
      const { repository, calls } = createRepository([
        candidateFixture({ recommended_subject_type: 'not-in-catalog' }),
      ]);
      const service = new PromotionGateService({ repository });

      const result = await service.approveCandidate('candidate-1', approver);

      expect(result).toEqual({
        candidate: expect.objectContaining({ promotion_status: 'rejected' }),
        graphEntity: null,
        rejected: true,
      });
      expect(calls.transition).toEqual([{
        id: 'candidate-1',
        status: 'rejected',
        meta: {
          actor_person_id: 'approver-1',
          decision_owner_person_id: 'approver-1',
          decision_reason: 'no catalog mapping',
        },
      }]);
    });

    it('rejects the candidate when recommended_subject_type is missing', async () => {
      const { repository, calls } = createRepository([
        candidateFixture({ recommended_subject_type: undefined }),
      ]);
      const service = new PromotionGateService({ repository });

      const result = await service.approveCandidate('candidate-1', approver);

      expect(result.rejected).toBe(true);
      expect(calls.transition[0].status).toBe('rejected');
    });

    it('promotes a valid candidate through approved and promoted_to_graph with provenance', async () => {
      const { repository, calls } = createRepository([candidateFixture()]);
      const { graphWriter, writes } = createGraphWriter();
      const service = new PromotionGateService({ repository, graphWriter });

      const result = await service.approveCandidate('candidate-1', approver, { reason: 'human review' });

      expect(calls.transition.map((entry) => [entry.status, entry.meta.decision_reason])).toEqual([
        ['approved', 'human review'],
        ['promoted_to_graph', 'promoted'],
      ]);
      expect(calls.transition[0].meta).toMatchObject({
        actor_person_id: 'approver-1',
        decision_owner_person_id: 'approver-1',
      });
      expect(writes).toHaveLength(1);
      expect(writes[0].payload).toEqual({
        type: 'philosophy',
        payload: {
          body: 'Cloud delivery principle',
          derived_from_candidate_id: 'candidate-1',
        },
        visibility: 'private',
        sensitivity: 'internal',
        role_min: 'member',
        agency_level: 'suggest',
        owner_person_id: 'owner-1',
        org_ids: ['org-1'],
        project_ids: ['project-1'],
        team_id: 'team-1',
      });
      expect(writes[0].options).toEqual({ derived_from_candidate_id: 'candidate-1' });
      expect(result.graphEntity).toEqual({ id: 'entity-1' });
      expect(result.candidate).toMatchObject({
        promotion_status: 'promoted_to_graph',
        promoted_graph_entity_id: 'entity-1',
      });
      expect(calls.promoted).toEqual([{ id: 'candidate-1', entityId: 'entity-1' }]);
    });

    it('uses the deterministic graph stub when no writer is configured', async () => {
      const { repository } = createRepository([candidateFixture({ recommended_subject_type: 'person' })]);
      const service = new PromotionGateService({ repository });

      const result = await service.approveCandidate('candidate-1', approver);

      expect(result.graphEntity).toEqual({ id: 'graph_candidate-1_person' });
      expect(result.candidate.promoted_graph_entity_id).toBe('graph_candidate-1_person');
    });

    it('honors a target override and maps a retired type on graph write', async () => {
      const { repository } = createRepository([candidateFixture()]);
      const service = new PromotionGateService({ repository });

      const result = await service.approveCandidate('candidate-1', approver, {
        targetSubjectType: 'customer',
      });

      expect(result.graphEntity).toEqual({ id: 'graph_candidate-1_org' });
    });

    it('writes retired-type payload attributes when using an explicit writer', async () => {
      const { repository } = createRepository([candidateFixture()]);
      const { graphWriter, writes } = createGraphWriter();
      const service = new PromotionGateService({ repository, graphWriter });

      await service.approveCandidate('candidate-1', approver, { targetSubjectType: 'customer' });

      expect(writes[0].payload.type).toBe('org');
      expect(writes[0].payload.payload).toMatchObject({
        orgType: 'customer',
        lifecycle_stage: 'customer',
        adr024_requested_type: 'customer',
      });
    });

    it('resumes a promoted candidate without repeating transitions or writes', async () => {
      const { repository, calls } = createRepository([
        candidateFixture({
          promotion_status: 'promoted_to_graph',
          promoted_graph_entity_id: 'existing-entity',
        }),
      ]);
      const { graphWriter, writes } = createGraphWriter();
      const service = new PromotionGateService({ repository, graphWriter });

      const result = await service.approveCandidate('candidate-1', approver);

      expect(result).toEqual({
        candidate: expect.objectContaining({ promotion_status: 'promoted_to_graph' }),
        graphEntity: { id: 'existing-entity' },
        resumed: true,
      });
      expect(calls.transition).toEqual([]);
      expect(writes).toEqual([]);
      expect(calls.promoted).toEqual([]);
    });

    it('completes graph write and id attachment for a promoted candidate missing the entity id', async () => {
      const { repository, calls } = createRepository([
        candidateFixture({
          promotion_status: 'promoted_to_graph',
          recommended_subject_type: 'person',
        }),
      ]);
      const service = new PromotionGateService({ repository });

      const result = await service.approveCandidate('candidate-1', approver);

      expect(result).toEqual({
        candidate: expect.objectContaining({ promoted_graph_entity_id: 'graph_candidate-1_person' }),
        graphEntity: { id: 'graph_candidate-1_person' },
        resumed: true,
      });
      expect(calls.transition).toEqual([]);
      expect(calls.promoted).toEqual([{ id: 'candidate-1', entityId: 'graph_candidate-1_person' }]);
    });

    it('skips the approved transition only when resumeApproved is true and status is approved', async () => {
      const { repository, calls } = createRepository([
        candidateFixture({ promotion_status: 'approved' }),
      ]);
      const service = new PromotionGateService({ repository });

      const result = await service.approveCandidate('candidate-1', approver, { resumeApproved: true });

      expect(calls.transition.map((entry) => entry.status)).toEqual(['promoted_to_graph']);
      expect(result.candidate.promoted_graph_entity_id).toBe('graph_candidate-1_philosophy');
    });

    it('still approves when resumeApproved is true but the candidate is not yet approved', async () => {
      const { repository, calls } = createRepository([
        candidateFixture({ promotion_status: 'pending_approval' }),
      ]);
      const service = new PromotionGateService({ repository });

      await service.approveCandidate('candidate-1', approver, { resumeApproved: true });

      expect(calls.transition.map((entry) => entry.status)).toEqual([
        'approved',
        'promoted_to_graph',
      ]);
    });

    it('does not resume an approved candidate without resumeApproved', async () => {
      const { repository, calls } = createRepository([
        candidateFixture({ promotion_status: 'approved' }),
      ]);
      const service = new PromotionGateService({ repository });

      await service.approveCandidate('candidate-1', approver);

      expect(calls.transition.map((entry) => entry.status)).toEqual([
        'approved',
        'promoted_to_graph',
      ]);
    });
  });

  describe('requestApproval', () => {
    it('moves the candidate to pending_approval with a null decision owner by default', async () => {
      const { repository, calls } = createRepository([candidateFixture()]);
      const service = new PromotionGateService({ repository });

      const result = await service.requestApproval('candidate-1', { actor_person_id: 'actor-1' });

      expect(result.promotion_status).toBe('pending_approval');
      expect(calls.transition).toEqual([{
        id: 'candidate-1',
        status: 'pending_approval',
        meta: {
          actor_person_id: 'actor-1',
          decision_owner_person_id: null,
          decision_reason: 'request approval',
        },
      }]);
    });

    it('forwards an explicit decision owner', async () => {
      const { repository, calls } = createRepository([candidateFixture()]);
      const service = new PromotionGateService({ repository });

      await service.requestApproval('candidate-1', {
        actor_person_id: 'actor-1',
        decision_owner_person_id: 'owner-1',
      });

      expect(calls.transition[0].meta.decision_owner_person_id).toBe('owner-1');
    });
  });

  describe('rejectCandidate', () => {
    it('uses the default reason and transitions to rejected', async () => {
      const { repository, calls } = createRepository([candidateFixture()]);
      const service = new PromotionGateService({ repository });

      const result = await service.rejectCandidate('candidate-1', approver);

      expect(result.promotion_status).toBe('rejected');
      expect(calls.transition).toEqual([{
        id: 'candidate-1',
        status: 'rejected',
        meta: {
          actor_person_id: 'approver-1',
          decision_owner_person_id: 'approver-1',
          decision_reason: 'rejected',
        },
      }]);
    });

    it('records a custom rejection reason', async () => {
      const { repository, calls } = createRepository([candidateFixture()]);
      const service = new PromotionGateService({ repository });

      await service.rejectCandidate('candidate-1', approver, 'insufficient evidence');

      expect(calls.transition[0].meta.decision_reason).toBe('insufficient evidence');
    });
  });

  describe('redactCandidate', () => {
    it('rejects an empty or non-string redacted body without touching the repository', async () => {
      const { repository, calls } = createRepository([candidateFixture()]);
      const service = new PromotionGateService({ repository });

      await expect(service.redactCandidate('candidate-1', approver, '')).rejects.toThrow('redactedBody required');
      await expect(service.redactCandidate('candidate-1', approver, undefined as any))
        .rejects.toThrow('redactedBody required');
      expect(calls.redactions).toEqual([]);
      expect(calls.audits).toEqual([]);
    });

    it('stores the redacted body and records an audit entry', async () => {
      const { repository, calls } = createRepository([
        candidateFixture({ promotion_status: 'pending_approval', redaction_status: 'needs_redaction' }),
      ]);
      const service = new PromotionGateService({ repository });

      const result = await service.redactCandidate('candidate-1', approver, 'contact [redacted]');

      expect(result).toMatchObject({
        redaction_status: 'redacted',
        body: 'contact [redacted]',
        promotion_status: 'pending_approval',
      });
      expect(calls.redactions).toEqual([
        { id: 'candidate-1', status: 'redacted', body: 'contact [redacted]' },
      ]);
      expect(calls.audits).toEqual([{
        candidate_id: 'candidate-1',
        actor_person_id: 'approver-1',
        decision_owner_person_id: 'approver-1',
        decision_reason: 'redaction applied',
        previous_status: 'pending_approval',
        next_status: 'pending_approval',
        evidence_ids: null,
      }]);
    });
  });

  describe('autoPromote', () => {
    const applyingPolicy = {
      name: 'auto-policy',
      applies() {
        return { applies: true, reason: 'trusted' };
      },
      targetSubjectType() {
        return 'decision';
      },
      buildGraphPayload(candidate: Candidate) {
        return { text: candidate.body };
      },
    };

    it('throws when the candidate does not exist', async () => {
      const { repository } = createRepository();
      const service = new PromotionGateService({ repository });

      await expect(service.autoPromote('missing', applyingPolicy, 'trusted'))
        .rejects.toThrow('candidate not found: missing');
    });

    it('refuses to auto-promote a candidate needing redaction', async () => {
      const { repository, calls } = createRepository([
        candidateFixture({ redaction_status: 'needs_redaction' }),
      ]);
      const service = new PromotionGateService({ repository });

      await expect(service.autoPromote('candidate-1', applyingPolicy, 'trusted'))
        .rejects.toBeInstanceOf(CandidateRedactionRequiredError);
      expect(calls.transition).toEqual([]);
    });

    it('throws when the policy declines during auto-promotion', async () => {
      const { repository, calls } = createRepository([candidateFixture()]);
      const service = new PromotionGateService({ repository });

      await expect(service.autoPromote('candidate-1', {
        ...applyingPolicy,
        applies: () => ({ applies: false, reason: 'not-eligible' }),
      }, 'trusted')).rejects.toThrow('policy auto-policy declined: not-eligible');
      expect(calls.transition).toEqual([]);
    });

    it('promotes with the policy payload and optional promote recorder', async () => {
      const { repository, calls } = createRepository([candidateFixture()]);
      const { graphWriter, writes } = createGraphWriter();
      const service = new PromotionGateService({ repository, graphWriter });

      const result = await service.autoPromote('candidate-1', applyingPolicy, 'trusted');

      expect(result.graphEntity).toEqual({ id: 'entity-1' });
      expect(result.candidate).toMatchObject({
        promotion_status: 'promoted_to_graph',
        promoted_graph_entity_id: 'entity-1',
      });
      expect(writes[0].payload).toMatchObject({
        type: 'decision',
        payload: { text: 'Cloud delivery principle' },
      });
      expect(calls.promoted).toEqual([{ id: 'candidate-1', entityId: 'entity-1' }]);
    });

    it('works when the policy has no promote recorder', async () => {
      const { repository } = createRepository([candidateFixture()]);
      const service = new PromotionGateService({ repository });

      const result = await service.autoPromote('candidate-1', applyingPolicy, 'trusted');

      expect(result.graphEntity).toEqual({ id: 'graph_candidate-1_decision' });
    });
  });

  describe('expireCandidate', () => {
    it('transitions to expired with the system actor', async () => {
      const { repository, calls } = createRepository([candidateFixture()]);
      const service = new PromotionGateService({ repository });

      const result = await service.expireCandidate('candidate-1');

      expect(result.promotion_status).toBe('expired');
      expect(calls.transition).toEqual([{
        id: 'candidate-1',
        status: 'expired',
        meta: {
          actor_person_id: 'system:expire',
          decision_reason: 'expired',
        },
      }]);
    });
  });

  describe('_writeGraph', () => {
    it('rejects a candidate that needs redaction at the graph boundary', async () => {
      const { repository } = createRepository();
      const { graphWriter, writes } = createGraphWriter();
      const service = new PromotionGateService({ repository, graphWriter });

      await expect(service._writeGraph(candidateFixture({ redaction_status: 'needs_redaction' })))
        .rejects.toBeInstanceOf(CandidateRedactionRequiredError);
      expect(writes).toEqual([]);
    });

    it('uses an explicit candidate payload instead of the body fallback', async () => {
      const { repository } = createRepository();
      const { graphWriter, writes } = createGraphWriter();
      const service = new PromotionGateService({ repository, graphWriter });

      await service._writeGraph(candidateFixture({
        recommended_subject_type: 'philosophy',
        body: 'raw body',
        payload: { title: 'Curated title' },
      }));

      expect(writes[0].payload.payload).toEqual({ title: 'Curated title' });
    });

    it('merges retired-type attributes into the explicit payload', async () => {
      const { repository } = createRepository();
      const { graphWriter, writes } = createGraphWriter();
      const service = new PromotionGateService({ repository, graphWriter });

      await service._writeGraph(candidateFixture({
        recommended_subject_type: 'frame',
        payload: { title: 'Scoped frame' },
      }));

      expect(writes[0].payload).toMatchObject({
        type: 'philosophy',
        payload: {
          title: 'Scoped frame',
          philosophy_scope: 'project',
          adr024_requested_type: 'frame',
        },
      });
    });

    it('falls back to the deterministic stub when a writer has no createEntity', async () => {
      const { repository } = createRepository();
      const service = new PromotionGateService({
        repository,
        graphWriter: {} as any,
      });

      await expect(service._writeGraph(candidateFixture({ recommended_subject_type: 'person' })))
        .resolves.toEqual({ id: 'graph_candidate-1_person' });
    });
  });

  describe('listCandidates', () => {
    const records = [
      candidateFixture({ id: 'private-own', visibility: 'private', owner_person_id: 'viewer-1' }),
      candidateFixture({ id: 'private-other', visibility: 'private', owner_person_id: 'someone-else' }),
      candidateFixture({ id: 'public', visibility: 'public', owner_person_id: 'someone-else' }),
      candidateFixture({ id: 'team-match', visibility: 'team', owner_person_id: 'someone-else', team_id: 'team-1' }),
      candidateFixture({ id: 'team-other', visibility: 'team', owner_person_id: 'someone-else', team_id: 'team-2' }),
      candidateFixture({ id: 'org-match', visibility: 'org', owner_person_id: 'someone-else', org_ids: ['org-9', 'org-1'] }),
      candidateFixture({ id: 'org-other', visibility: 'org', owner_person_id: 'someone-else', org_ids: ['org-2'] }),
      candidateFixture({
        id: 'recommended-approver',
        visibility: 'private',
        owner_person_id: 'someone-else',
        recommended_owner_person_id: 'viewer-1',
      }),
    ];

    it('returns every record when no viewer is supplied', () => {
      const { repository } = createRepository(records);
      const service = new PromotionGateService({ repository });

      expect(service.listCandidates()).toHaveLength(records.length);
    });

    it('filters by ownership, visibility, team, org, and approver fallback', () => {
      const { repository } = createRepository(records);
      const service = new PromotionGateService({ repository });

      const visible = service.listCandidates(undefined, {
        sub: 'viewer-1',
        team_ids: ['team-1'],
        org_ids: ['org-1'],
      }) as Candidate[];

      expect(visible.map((record) => record.id)).toEqual([
        'private-own',
        'public',
        'team-match',
        'org-match',
        'recommended-approver',
      ]);
    });

    it('hides team and org records when the viewer has no memberships', () => {
      const { repository } = createRepository(records);
      const service = new PromotionGateService({ repository });

      const visible = service.listCandidates(undefined, { sub: 'viewer-1' }) as Candidate[];

      expect(visible.map((record) => record.id)).toEqual(['private-own', 'public', 'recommended-approver']);
    });

    it('applies the same ACL to an asynchronous repository result', async () => {
      const { repository } = createRepository(records);
      repository.list = (() => Promise.resolve(records)) as any;
      const service = new PromotionGateService({ repository });

      const result = service.listCandidates(undefined, {
        sub: 'viewer-1',
        team_ids: ['team-1'],
        org_ids: ['org-1'],
      }) as Promise<Candidate[]>;

      expect(result).toBeInstanceOf(Promise);
      expect((await result).map((record) => record.id)).toEqual([
        'private-own',
        'public',
        'team-match',
        'org-match',
        'recommended-approver',
      ]);
    });

    it('forwards the filter to the repository', () => {
      const filters: Candidate[] = [];
      const { repository } = createRepository(records);
      repository.list = ((filter: Candidate) => {
        filters.push(filter);
        return [];
      }) as any;
      const service = new PromotionGateService({ repository });

      service.listCandidates({ owner_person_id: 'owner-1' });

      expect(filters).toEqual([{ owner_person_id: 'owner-1' }]);
    });
  });

  describe('audit and scan block reads', () => {
    it('delegates listAudit and listScanBlocks to the repository', () => {
      const audit = [{ candidate_id: 'candidate-1' }];
      const blocks = [{ source_event_id: 'event-1' }];
      const repository = {
        listAudit: (candidateId: string) => audit.filter((entry) => entry.candidate_id === candidateId),
        listScanBlocks: () => blocks,
      };
      const service = new PromotionGateService({ repository: repository as any });

      expect(service.listAudit('candidate-1')).toEqual(audit);
      expect(service.listAudit('candidate-2')).toEqual([]);
      expect(service.listScanBlocks()).toBe(blocks);
    });
  });
});
