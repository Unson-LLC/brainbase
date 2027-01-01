import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COMPANY_OS_RECEIPT_LINK_SIDECAR,
  createCompanyOsReceiptAdapter,
  createOutcomeCaseReceiptSourcePort,
  type ReceiptAccessContext,
  type ReceiptLinkRequest,
  type ReceiptSourceKind,
  type ReceiptSourcePort,
  type ReceiptSourceReference
} from '../src/company-os-receipt-adapter.js';
import type {
  EvaluationAccessContext,
  OutcomeCaseCanonicalSource,
  OutcomeCasePort,
  OutcomeCaseRead,
  OutcomeCaseReference
} from '../src/company-os-evaluation.js';

const dataDirs: string[] = [];

afterEach(async () => {
  await Promise.all(dataDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function dataDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'brainbase-receipt-boundary-'));
  dataDirs.push(directory);
  return directory;
}

const access: ReceiptAccessContext = { principal: 'reviewer-1' };
const recordedAt = '2026-10-01T00:00:00.000Z';

/** In-memory source port that records each argument it receives. */
function memoryPort(
  current: Map<string, ReceiptSourceReference>,
  seen: ReceiptSourceReference[] = [],
  options: { readonly mutateArgument?: boolean } = {}
): ReceiptSourcePort {
  return {
    async read(reference) {
      seen.push(JSON.parse(JSON.stringify(reference)) as ReceiptSourceReference);
      if (options.mutateArgument) {
        (reference as { state: string }).state = 'mutated-by-provider';
        (reference.owner_refs as unknown[]).push({ status: 'unknown', reason: 'not_recorded' });
      }
      const value = current.get(reference.id);
      return value === undefined ? null : { reference: JSON.parse(JSON.stringify(value)) as ReceiptSourceReference };
    }
  };
}

function ports(port: ReceiptSourcePort): Partial<Record<ReceiptSourceKind, ReceiptSourcePort>> {
  return { run_receipt: port, decision_event: port };
}

function outcomeRead(
  reference: OutcomeCaseReference,
  source: OutcomeCaseCanonicalSource,
  overrides: Partial<OutcomeCaseRead['reference']> = {}
): OutcomeCaseRead {
  return {
    reference: { id: reference.id, revision: '5', digest: 'sha256:outcome-5', ...overrides },
    source,
    acl: { ownerId: 'owner-1', visibility: 'private', readerIds: ['reviewer-1'], writerIds: [] },
    scope: { subjectIds: ['project-sample'], validFrom: '2026-01-01T00:00:00.000Z' }
  };
}

describe('company OS receipt adapter: OutcomeCase optional fields', () => {
  it('omits revision and digest from the OutcomeCase lookup when the locator has none', async () => {
    const lookups: OutcomeCaseReference[] = [];
    const actors: EvaluationAccessContext[] = [];
    const port = createOutcomeCaseReceiptSourcePort({
      async read(reference, actor) {
        lookups.push(reference);
        actors.push(actor);
        return outcomeRead(reference, { state: 'open', owner_refs: [] });
      }
    });

    await port.read({ kind: 'outcome_case', id: 'case-a', hash: null, state: 'any', owner_refs: [] }, access);

    expect(lookups).toEqual([{ id: 'case-a' }]);
    expect(Object.keys(lookups[0])).toEqual(['id']);
    expect(actors).toEqual([{ principal: 'reviewer-1' }]);
    expect('scope' in actors[0]).toBe(false);
  });

  it('forwards revision, hash as digest, and scope when the locator records them', async () => {
    const lookups: OutcomeCaseReference[] = [];
    const actors: EvaluationAccessContext[] = [];
    const scope = { subjectIds: ['project-sample'], validFrom: '2026-01-01T00:00:00.000Z' };
    const port = createOutcomeCaseReceiptSourcePort({
      async read(reference, actor) {
        lookups.push(reference);
        actors.push(actor);
        return outcomeRead(reference, { state: 'open', owner_refs: [] });
      }
    });

    await port.read(
      { kind: 'outcome_case', id: 'case-b', revision: '5', hash: 'sha256:outcome-5', state: 'any', owner_refs: [] },
      { principal: 'reviewer-1', scope }
    );

    expect(lookups).toEqual([{ id: 'case-b', revision: '5', digest: 'sha256:outcome-5' }]);
    expect(actors).toEqual([{ principal: 'reviewer-1', scope }]);
  });

  it('keeps absent owner revision/digest and absent conditions absent in the projection', async () => {
    const port = createOutcomeCaseReceiptSourcePort({
      async read(reference) {
        return outcomeRead(reference, {
          state: 'closed',
          owner_refs: [
            { status: 'typed', ref: { id: 'project-sample', type: 'project' } },
            { status: 'unknown', reason: 'source_unavailable' }
          ]
        });
      }
    });

    const projection = await port.read(
      { kind: 'outcome_case', id: 'case-c', hash: null, state: 'any', owner_refs: [] },
      access
    );

    expect(projection).toEqual({
      reference: {
        kind: 'outcome_case',
        id: 'case-c',
        revision: '5',
        hash: 'sha256:outcome-5',
        state: 'closed',
        owner_refs: [
          { status: 'typed', ref: { id: 'project-sample', type: 'project' } },
          { status: 'unknown', reason: 'source_unavailable' }
        ]
      }
    });
    expect(projection && 'conditions' in projection.reference).toBe(false);
    const typed = projection?.reference.owner_refs[0];
    expect(typed?.status === 'typed' && Object.keys(typed.ref)).toEqual(['id', 'type']);
  });

  it('returns a detached copy of the OutcomeCase source projection', async () => {
    const source: OutcomeCaseCanonicalSource = {
      state: 'closed',
      owner_refs: [{ status: 'typed', ref: { id: 'project-sample', type: 'project', revision: '2' } }],
      conditions: { channel: 'phone', tags: ['a', 'b'], nested: { level: 1 } }
    };
    const snapshot = JSON.parse(JSON.stringify(source)) as OutcomeCaseCanonicalSource;
    const port = createOutcomeCaseReceiptSourcePort({
      async read(reference) {
        return outcomeRead(reference, source);
      }
    });

    const projection = await port.read(
      { kind: 'outcome_case', id: 'case-d', hash: null, state: 'any', owner_refs: [] },
      access
    );
    expect(projection?.reference.conditions).toEqual(snapshot.conditions);
    expect(projection?.reference.conditions).not.toBe(source.conditions);
    expect(projection?.reference.owner_refs).not.toBe(source.owner_refs);

    ((projection?.reference.conditions?.tags) as unknown[]).push('c');
    (projection?.reference.owner_refs as unknown[]).length = 0;
    expect(source).toEqual(snapshot);
  });

  it.each([
    ['missing revision', { revision: undefined as unknown as string }],
    ['blank digest', { digest: '  ' }],
    ['blank id', { id: '' }]
  ])('rejects canonical metadata with %s as source_unavailable', async (_label, overrides) => {
    const port = createOutcomeCaseReceiptSourcePort({
      async read(reference) {
        return outcomeRead(reference, { state: 'closed', owner_refs: [] }, overrides);
      }
    });
    await expect(port.read(
      { kind: 'outcome_case', id: 'case-e', hash: null, state: 'any', owner_refs: [] },
      access
    )).rejects.toMatchObject({ code: 'source_unavailable' });
  });

  it('rejects a locator of a different source kind without calling the OutcomeCase port', async () => {
    let calls = 0;
    const outcome: OutcomeCasePort = {
      async read(reference) {
        calls += 1;
        return outcomeRead(reference, { state: 'closed', owner_refs: [] });
      }
    };
    const port = createOutcomeCaseReceiptSourcePort(outcome);
    await expect(port.read(
      { kind: 'run_receipt', id: 'run-x', hash: null, state: 'any', owner_refs: [] },
      access
    )).rejects.toMatchObject({ code: 'invalid_input' });
    expect(calls).toBe(0);
  });
});

describe('company OS receipt adapter: link snapshot without optional fields', () => {
  it('stores and reads back a source that has no revision, hash, or conditions', async () => {
    const directory = await dataDir();
    const minimal: ReceiptSourceReference = {
      kind: 'decision_event',
      id: 'event-minimal',
      hash: null,
      state: 'received',
      owner_refs: [{ status: 'typed', ref: { id: 'person-1', type: 'person' } }]
    };
    const adapter = createCompanyOsReceiptAdapter({
      dataDir: directory,
      sourcePorts: ports(memoryPort(new Map([[minimal.id, minimal]])))
    });

    const linked = await adapter.link({
      id: 'link-minimal',
      source: minimal,
      judgment_refs: [{ kind: 'decision', id: 'decision-1' }],
      recorded_at: recordedAt,
      access
    });

    expect(linked.link.source).toEqual(minimal);
    expect(Object.keys(linked.link.source).sort()).toEqual(['hash', 'id', 'kind', 'owner_refs', 'state']);
    expect(linked.link.source.hash).toBeNull();
    expect(linked.link.judgment_refs).toEqual([{ kind: 'decision', id: 'decision-1' }]);
    expect(Object.keys(linked.link.judgment_refs[0])).toEqual(['kind', 'id']);
    expect(linked.source_read).toEqual({ reference: minimal, state_changed: false });

    const stored = JSON.parse(await readFile(join(directory, COMPANY_OS_RECEIPT_LINK_SIDECAR), 'utf8')) as {
      records: Array<Record<string, unknown> & { source: Record<string, unknown>; judgment_refs: Array<Record<string, unknown>> }>;
    };
    expect(stored.records).toHaveLength(1);
    expect(stored.records[0].source).toEqual(minimal);
    expect('revision' in stored.records[0].source).toBe(false);
    expect('conditions' in stored.records[0].source).toBe(false);
    expect(stored.records[0].source.hash).toBeNull();
    expect('revision' in stored.records[0].judgment_refs[0]).toBe(false);
    expect('digest' in stored.records[0].judgment_refs[0]).toBe(false);

    const read = await adapter.read('link-minimal', access);
    expect(read).toEqual(linked);
  });

  it('fails closed on read when a recorded-absent revision or conditions later appear', async () => {
    const directory = await dataDir();
    const minimal: ReceiptSourceReference = {
      kind: 'run_receipt',
      id: 'run-minimal',
      hash: null,
      state: 'success',
      owner_refs: []
    };
    const current = new Map([[minimal.id, minimal]]);
    const adapter = createCompanyOsReceiptAdapter({ dataDir: directory, sourcePorts: ports(memoryPort(current)) });
    await adapter.link({ id: 'link-run-minimal', source: minimal, judgment_refs: [], recorded_at: recordedAt, access });

    for (const appeared of [
      { ...minimal, revision: '1' },
      { ...minimal, hash: 'sha256:late' },
      { ...minimal, conditions: { late: true } }
    ]) {
      current.set(minimal.id, appeared);
      await expect(adapter.read('link-run-minimal', access)).rejects.toMatchObject({ code: 'integrity_mismatch' });
    }

    current.set(minimal.id, { ...minimal, state: 'failed' });
    const transitioned = await adapter.read('link-run-minimal', access);
    expect(transitioned?.link.source.state).toBe('success');
    expect(transitioned?.source_read.state_changed).toBe(true);
  });
});

describe('company OS receipt adapter: original input preservation', () => {
  it('does not mutate the caller request and is not affected by later request mutation', async () => {
    const directory = await dataDir();
    const source: ReceiptSourceReference = {
      kind: 'run_receipt',
      id: 'run-keep',
      revision: '3',
      hash: 'sha256:keep',
      state: 'success',
      owner_refs: [{ status: 'typed', ref: { id: 'project-sample', type: 'project', revision: '1' } }],
      conditions: { mode: 'dry', limits: [1, 2] }
    };
    const adapter = createCompanyOsReceiptAdapter({
      dataDir: directory,
      sourcePorts: ports(memoryPort(new Map([[source.id, source]])))
    });
    const request: ReceiptLinkRequest = {
      id: 'link-keep',
      source: JSON.parse(JSON.stringify(source)) as ReceiptSourceReference,
      judgment_refs: [{ kind: 'evidence', id: 'evidence-1', digest: 'sha256:evidence' }],
      recorded_at: recordedAt,
      access: { principal: 'reviewer-1' }
    };
    const before = JSON.parse(JSON.stringify(request)) as ReceiptLinkRequest;

    const linked = await adapter.link(request);
    expect(request).toEqual(before);
    expect(linked.link.source).not.toBe(request.source);
    expect(linked.link.judgment_refs).not.toBe(request.judgment_refs);

    (request.source.conditions?.limits as unknown[]).push(3);
    (request.judgment_refs as unknown[]).push({ kind: 'problem', id: 'problem-late' });
    (request.source as { state: string }).state = 'changed-after-link';

    const read = await adapter.read('link-keep', access);
    expect(read?.link.source).toEqual(source);
    expect(read?.link.judgment_refs).toEqual(before.judgment_refs);
  });

  it('passes a detached locator copy so a provider mutating its argument cannot alter the snapshot', async () => {
    const directory = await dataDir();
    const source: ReceiptSourceReference = {
      kind: 'run_receipt',
      id: 'run-provider',
      revision: '1',
      hash: 'sha256:provider',
      state: 'success',
      owner_refs: [{ status: 'unknown', reason: 'legacy_untyped' }]
    };
    const seen: ReceiptSourceReference[] = [];
    const adapter = createCompanyOsReceiptAdapter({
      dataDir: directory,
      sourcePorts: ports(memoryPort(new Map([[source.id, source]]), seen, { mutateArgument: true }))
    });
    const requestSource = JSON.parse(JSON.stringify(source)) as ReceiptSourceReference;

    await adapter.link({ id: 'link-provider', source: requestSource, judgment_refs: [], recorded_at: recordedAt, access });
    expect(requestSource).toEqual(source);

    const first = await adapter.read('link-provider', access);
    const second = await adapter.read('link-provider', access);
    expect(first?.link.source).toEqual(source);
    expect(second?.link.source).toEqual(source);
    expect(seen.map((item) => item.state)).toEqual(['success', 'success', 'success']);
    expect(seen.every((item) => item.owner_refs.length === 1)).toBe(true);
  });

  it('returns projections that callers can mutate without changing later reads', async () => {
    const directory = await dataDir();
    const source: ReceiptSourceReference = {
      kind: 'decision_event',
      id: 'event-detached',
      hash: 'sha256:event',
      state: 'received',
      owner_refs: [{ status: 'typed', ref: { id: 'team-1', type: 'team', digest: 'sha256:team' } }],
      conditions: { window: { from: 1, to: 2 } }
    };
    const adapter = createCompanyOsReceiptAdapter({
      dataDir: directory,
      sourcePorts: ports(memoryPort(new Map([[source.id, source]])))
    });
    const linked = await adapter.link({
      id: 'link-detached',
      source,
      judgment_refs: [{ kind: 'objective', id: 'objective-1', revision: '1' }],
      recorded_at: recordedAt,
      access
    });

    (linked.link.source.owner_refs as unknown[]).length = 0;
    ((linked.link.source.conditions?.window) as Record<string, unknown>).to = 99;
    (linked.link.judgment_refs as unknown[]).length = 0;
    (linked.source_read.reference as { state: string }).state = 'mutated';

    const [listed] = await adapter.list(access);
    expect(listed.link.source).toEqual(source);
    expect(listed.link.judgment_refs).toEqual([{ kind: 'objective', id: 'objective-1', revision: '1' }]);
    expect(listed.source_read.reference).toEqual(source);
    expect(listed.source_read.state_changed).toBe(false);
  });
});
