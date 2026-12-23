import { describe, it, expect } from 'vitest';
import { AgentControlCatalogService } from '../src/automation-run-core/agent-control-catalog-service.js';

type CatalogRecord = { id: string; scope?: string; [key: string]: unknown };
type CallLog = Array<{ method: string; args: unknown[] }>;

const CATALOG_KINDS = [
  { list: 'listRoleAgentInstances', create: 'createRoleAgentInstance' },
  { list: 'listWorkflowTemplates', create: 'createWorkflowTemplate' },
  { list: 'listWorkflowBindings', create: 'createWorkflowBinding' },
  { list: 'listWorkflowTriggers', create: 'createWorkflowTrigger' },
] as const;

/** In-memory runtime stub: one collection per catalog kind, with every call recorded. */
function createInMemoryRuntime() {
  const calls: CallLog = [];
  const stores = new Map<string, CatalogRecord[]>();
  const runtime: Record<string, (...args: any[]) => unknown> = {};

  for (const kind of CATALOG_KINDS) {
    const store: CatalogRecord[] = [];
    stores.set(kind.list, store);
    runtime[kind.list] = (...args: any[]) => {
      calls.push({ method: kind.list, args });
      const filter = args[0] as { scope?: string } | undefined;
      const rows = filter?.scope === undefined ? store : store.filter((row) => row.scope === filter.scope);
      return rows.map((row) => ({ ...row }));
    };
    runtime[kind.create] = (...args: any[]) => {
      calls.push({ method: kind.create, args });
      const input = args[0] as CatalogRecord | undefined;
      if (!input || typeof input.id !== 'string' || input.id === '') {
        throw new Error(`${kind.create}: id is required`);
      }
      if (store.some((row) => row.id === input.id)) {
        throw new Error(`${kind.create}: duplicate id ${input.id}`);
      }
      const record = { ...input };
      store.push(record);
      return { ...record };
    };
  }

  return { runtime, calls, stores };
}

describe('AgentControlCatalogService boundary', () => {
  it('keeps the injected runtime and exposes every catalog operation', () => {
    const { runtime } = createInMemoryRuntime();
    const service = new AgentControlCatalogService({ runtime });

    expect(service.runtime).toBe(runtime);
    for (const kind of CATALOG_KINDS) {
      expect(typeof (service as any)[kind.list]).toBe('function');
      expect(typeof (service as any)[kind.create]).toBe('function');
    }
  });

  it.each(CATALOG_KINDS)('returns an empty list for $list before anything is registered', (kind) => {
    const { runtime } = createInMemoryRuntime();
    const service = new AgentControlCatalogService({ runtime }) as any;

    expect(service[kind.list]()).toEqual([]);
  });

  it.each(CATALOG_KINDS)('registers through $create and lists it back through $list', (kind) => {
    const { runtime, stores } = createInMemoryRuntime();
    const service = new AgentControlCatalogService({ runtime }) as any;

    const created = service[kind.create]({ id: 'entry-1', scope: 'alpha', label: 'first' });
    service[kind.create]({ id: 'entry-2', scope: 'beta' });

    expect(created).toEqual({ id: 'entry-1', scope: 'alpha', label: 'first' });
    expect(service[kind.list]().map((row: CatalogRecord) => row.id)).toEqual(['entry-1', 'entry-2']);
    expect(stores.get(kind.list)).toHaveLength(2);
    // Other catalogs are untouched.
    for (const other of CATALOG_KINDS) {
      if (other.list !== kind.list) expect(stores.get(other.list)).toEqual([]);
    }
  });

  it('passes list filters through unchanged and returns an empty list for an unregistered scope', () => {
    const { runtime, calls } = createInMemoryRuntime();
    const service = new AgentControlCatalogService({ runtime });

    service.createWorkflowTemplate({ id: 'tpl-1', scope: 'alpha' });
    const filter = { scope: 'missing-scope' };

    expect(service.listWorkflowTemplates(filter)).toEqual([]);
    expect(service.listWorkflowTemplates({ scope: 'alpha' }).map((row: CatalogRecord) => row.id)).toEqual(['tpl-1']);
    const listCall = calls.find((call) => call.method === 'listWorkflowTemplates');
    expect(listCall?.args[0]).toBe(filter);
  });

  it('forwards every positional argument verbatim, including undefined', () => {
    const calls: CallLog = [];
    const runtime = {
      listWorkflowBindings: (...args: unknown[]) => {
        calls.push({ method: 'listWorkflowBindings', args });
        return 'sentinel';
      },
    };
    const service = new AgentControlCatalogService({ runtime });
    const options = { limit: 1 };

    expect(service.listWorkflowBindings(undefined, options, 3)).toBe('sentinel');
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toHaveLength(3);
    expect(calls[0].args[0]).toBeUndefined();
    expect(calls[0].args[1]).toBe(options);
    expect(calls[0].args[2]).toBe(3);
  });

  it('returns the runtime result as-is, including promises and null', async () => {
    const payload = [{ id: 'trigger-1' }];
    const runtime = {
      listWorkflowTriggers: () => Promise.resolve(payload),
      createWorkflowTrigger: () => null,
    };
    const service = new AgentControlCatalogService({ runtime });

    await expect(service.listWorkflowTriggers()).resolves.toBe(payload);
    expect(service.createWorkflowTrigger({ id: 'x' })).toBeNull();
  });

  it('propagates runtime errors for invalid or duplicate registrations without swallowing them', () => {
    const { runtime } = createInMemoryRuntime();
    const service = new AgentControlCatalogService({ runtime });

    expect(() => service.createRoleAgentInstance(undefined)).toThrow('createRoleAgentInstance: id is required');
    expect(() => service.createRoleAgentInstance({ id: '' })).toThrow('id is required');
    service.createRoleAgentInstance({ id: 'agent-1' });
    expect(() => service.createRoleAgentInstance({ id: 'agent-1' })).toThrow('duplicate id agent-1');
    expect(service.listRoleAgentInstances().map((row: CatalogRecord) => row.id)).toEqual(['agent-1']);
  });

  it('propagates rejected promises from the runtime', async () => {
    const runtime = {
      createWorkflowBinding: () => Promise.reject(new Error('binding target not found')),
    };
    const service = new AgentControlCatalogService({ runtime });

    await expect(service.createWorkflowBinding({ id: 'b-1' })).rejects.toThrow('binding target not found');
  });

  it('throws a TypeError when the runtime does not implement the requested operation', () => {
    const service = new AgentControlCatalogService({ runtime: {} });

    expect(() => service.listRoleAgentInstances()).toThrow(TypeError);
    expect(() => service.createWorkflowTrigger({ id: 't-1' })).toThrow(TypeError);
  });

  it('throws a TypeError on use when constructed without a runtime', () => {
    const service = new AgentControlCatalogService({} as any);

    expect(service.runtime).toBeUndefined();
    expect(() => service.listWorkflowTemplates()).toThrow(TypeError);
  });

  it('reads the runtime at call time, so a swapped runtime takes effect', () => {
    const first = createInMemoryRuntime();
    const second = createInMemoryRuntime();
    const service = new AgentControlCatalogService({ runtime: first.runtime });

    service.createWorkflowTemplate({ id: 'tpl-a' });
    service.runtime = second.runtime;

    expect(service.listWorkflowTemplates()).toEqual([]);
    expect(first.stores.get('listWorkflowTemplates')).toHaveLength(1);
  });

  it('keeps separate service instances isolated through their own runtimes', () => {
    const a = createInMemoryRuntime();
    const b = createInMemoryRuntime();
    const serviceA = new AgentControlCatalogService({ runtime: a.runtime });
    const serviceB = new AgentControlCatalogService({ runtime: b.runtime });

    serviceA.createWorkflowTrigger({ id: 'trigger-a' });

    expect(serviceA.listWorkflowTriggers().map((row: CatalogRecord) => row.id)).toEqual(['trigger-a']);
    expect(serviceB.listWorkflowTriggers()).toEqual([]);
    expect(b.calls.filter((call) => call.method.startsWith('create'))).toEqual([]);
  });
});
