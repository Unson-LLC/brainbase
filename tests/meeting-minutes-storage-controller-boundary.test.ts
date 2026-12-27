import { describe, expect, it } from 'vitest';

import type {
  MeetingMinutesExternalReference,
  MeetingMinutesReadResult,
  MeetingMinutesRegisterResult,
  MeetingMinutesStorageAdapter,
  MeetingMinutesStorageCapabilities,
} from '../src/meeting-minutes-storage.js';
import {
  MeetingMinutesStorageController,
  MeetingMinutesStorageControllerError,
  type MeetingMinutesControllerCorePort,
  type MeetingMinutesControllerDetail,
  type MeetingMinutesControllerRequestContext,
  type MeetingMinutesControllerSourceRef,
  type MeetingMinutesControllerVersionRecord,
  type MeetingMinutesExternalSourceIdentity,
  type MeetingMinutesExternalSourceRegistry,
  type MeetingMinutesStoragePlacement,
} from '../src/meeting-minutes-storage-controller.js';

/*
 * Boundary: when the core fails to persist minutes (or a precondition before
 * persisting fails), the controller must not run any of the steps that only
 * belong after a successful save — registering the external source identity,
 * reloading the meeting, or writing the core record.
 */

const CONTEXT = { principal_id: 'principal-boundary' } satisfies MeetingMinutesControllerRequestContext;
const PROVIDER = 'memory';

const CAPABILITIES: MeetingMinutesStorageCapabilities = Object.freeze({
  save: false,
  read: true,
  read_only: true,
  history: false,
  current_acl: 'injected',
  retention_delete: false,
});

const EXTERNAL: MeetingMinutesStoragePlacement = { kind: 'external', provider: PROVIDER, locator: 'minutes/1.txt' };

function reference(overrides: Partial<MeetingMinutesExternalReference> = {}): MeetingMinutesExternalReference {
  return {
    provider: PROVIDER,
    locator: 'minutes/1.txt',
    revision: 'rev-1',
    digest: 'sha256:0000',
    provenance: { source: 'external', adapter: 'filesystem', observed_at: '2026-01-01T00:00:00.000Z' },
    ...overrides,
  };
}

function detail(minutesIds: readonly string[] = ['minutes_1']): MeetingMinutesControllerDetail {
  return {
    meeting: { meeting_id: 'meeting_1' },
    minutes: minutesIds.map((minutes_id) => ({
      minutes_id,
      meeting_id: 'meeting_1',
      current_version_id: `${minutes_id}_v1`,
      revision: 1,
    })),
    versions: minutesIds.map((minutes_id) => ({
      version_id: `${minutes_id}_v1`,
      minutes_id,
      meeting_id: 'meeting_1',
    })),
    snapshot_revision: 1,
  };
}

class CoreFailure extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`core failed: ${code}`);
    this.code = code;
  }
}

interface CoreCalls {
  create_meeting: number;
  create_minutes: number;
  get_meeting: number;
  get_version: number;
  save_version: number;
  confirm_version: number;
}

interface StubCoreOptions {
  create_meeting?: () => Promise<MeetingMinutesControllerDetail>;
  create_minutes?: () => Promise<MeetingMinutesControllerDetail>;
  get_meeting?: () => Promise<MeetingMinutesControllerDetail>;
  get_version?: () => Promise<MeetingMinutesControllerVersionRecord>;
  save_version?: () => Promise<MeetingMinutesControllerDetail>;
}

function stubCore(options: StubCoreOptions = {}): { core: MeetingMinutesControllerCorePort; calls: CoreCalls } {
  const calls: CoreCalls = { create_meeting: 0, create_minutes: 0, get_meeting: 0, get_version: 0, save_version: 0, confirm_version: 0 };
  const core: MeetingMinutesControllerCorePort = {
    async create_meeting() {
      calls.create_meeting += 1;
      return (options.create_meeting ?? (async () => detail()))();
    },
    async create_minutes() {
      calls.create_minutes += 1;
      return (options.create_minutes ?? (async () => detail(['minutes_1', 'minutes_2'])))();
    },
    async get_meeting() {
      calls.get_meeting += 1;
      return (options.get_meeting ?? (async () => detail()))();
    },
    async get_version() {
      calls.get_version += 1;
      return (options.get_version ?? (async () => ({ version_id: 'minutes_1_v1', minutes_id: 'minutes_1', meeting_id: 'meeting_1', body: 'b' })))();
    },
    async save_version() {
      calls.save_version += 1;
      return (options.save_version ?? (async () => detail()))();
    },
    async confirm_version() {
      calls.confirm_version += 1;
      return detail();
    },
  };
  return { core, calls };
}

class RecordingRegistry implements MeetingMinutesExternalSourceRegistry {
  find_calls = 0;
  readonly registered: Array<{ source: MeetingMinutesControllerSourceRef; identity: MeetingMinutesExternalSourceIdentity }> = [];
  constructor(private readonly answers: Array<MeetingMinutesExternalSourceIdentity | undefined> = []) {}

  async find_existing(): Promise<MeetingMinutesExternalSourceIdentity | undefined> {
    const answer = this.answers[this.find_calls];
    this.find_calls += 1;
    return answer ? { ...answer } : undefined;
  }

  async register(source: MeetingMinutesControllerSourceRef, identity: MeetingMinutesExternalSourceIdentity): Promise<void> {
    this.registered.push({ source, identity });
  }
}

function stubAdapter(options: {
  register?: () => Promise<MeetingMinutesRegisterResult>;
  read_source?: () => Promise<MeetingMinutesReadResult>;
} = {}): MeetingMinutesStorageAdapter {
  return {
    capabilities: CAPABILITIES,
    register: options.register ?? (async () => ({ status: 'registered', reference: reference(), capabilities: CAPABILITIES })),
    read: async () => ({ status: 'unavailable', reason: 'not used', capabilities: CAPABILITIES }),
    ...(options.read_source ? { read_source: options.read_source } : {}),
    read_history: async () => ({ status: 'unsupported', operation: 'read_history', capability: 'history', reason: 'n/a', capabilities: CAPABILITIES }),
    save: async () => ({ status: 'unsupported', operation: 'save', capability: 'save', reason: 'n/a', capabilities: CAPABILITIES }),
    delete: async () => ({ status: 'unsupported', operation: 'retention_delete', capability: 'retention_delete', reason: 'n/a', capabilities: CAPABILITIES }),
  };
}

function controllerWith(core: MeetingMinutesControllerCorePort, registry: MeetingMinutesExternalSourceRegistry, adapter = stubAdapter()) {
  return new MeetingMinutesStorageController({
    core,
    external_registry: registry,
    external_adapters: [{ provider: PROVIDER, adapter }],
  });
}

describe('MeetingMinutesStorageController: no post-success work after a failed save', () => {
  it('save_version (external): a core failure is rethrown unchanged and the source is never registered', async () => {
    const failure = new CoreFailure('revision_conflict');
    const { core, calls } = stubCore({ save_version: async () => { throw failure; } });
    const registry = new RecordingRegistry();
    const controller = controllerWith(core, registry);

    await expect(controller.save_version({ minutes_id: 'minutes_1', expected_revision: 1 }, EXTERNAL, CONTEXT)).rejects.toBe(failure);

    expect(calls.save_version).toBe(1);
    expect(registry.registered).toEqual([]);
    // Only the dedupe lookup before saving; no idempotency recovery lookup for a non-idempotency error.
    expect(registry.find_calls).toBe(1);
    expect(calls.get_meeting).toBe(0);
  });

  it('create_meeting (external): a core failure leaves the registry untouched', async () => {
    const failure = new CoreFailure('storage_unavailable');
    const { core, calls } = stubCore({ create_meeting: async () => { throw failure; } });
    const registry = new RecordingRegistry();
    const controller = controllerWith(core, registry);

    await expect(controller.create_meeting({ title: 'Boundary' }, EXTERNAL, CONTEXT)).rejects.toBe(failure);

    expect(calls.create_meeting).toBe(1);
    expect(registry.registered).toEqual([]);
    expect(registry.find_calls).toBe(1);
    expect(calls.get_meeting).toBe(0);
  });

  it('create_minutes (external): a core failure leaves the registry untouched and does not reload the meeting', async () => {
    const failure = new CoreFailure('forbidden');
    const { core, calls } = stubCore({ create_minutes: async () => { throw failure; } });
    const registry = new RecordingRegistry();
    const controller = controllerWith(core, registry);

    await expect(controller.create_minutes('meeting_1', { expected_revision: 1 }, EXTERNAL, CONTEXT)).rejects.toBe(failure);

    expect(calls.create_minutes).toBe(1);
    // The single get_meeting is the "before" snapshot taken ahead of the save.
    expect(calls.get_meeting).toBe(1);
    expect(registry.registered).toEqual([]);
  });

  it('save_version (native): a core failure propagates and never reaches the external registry', async () => {
    const failure = new CoreFailure('revision_conflict');
    const { core, calls } = stubCore({ save_version: async () => { throw failure; } });
    const registry = new RecordingRegistry();
    const controller = controllerWith(core, registry);

    await expect(controller.save_version({ minutes_id: 'minutes_1', expected_revision: 1 }, { kind: 'native', body: 'x' }, CONTEXT)).rejects.toBe(failure);

    expect(calls.save_version).toBe(1);
    expect(registry.find_calls).toBe(0);
    expect(registry.registered).toEqual([]);
  });

  it('save_version (external): an idempotency_conflict with no recorded identity rethrows the original error without reloading', async () => {
    const failure = new CoreFailure('idempotency_conflict');
    const { core, calls } = stubCore({ save_version: async () => { throw failure; } });
    const registry = new RecordingRegistry([undefined, undefined]);
    const controller = controllerWith(core, registry);

    await expect(controller.save_version({ minutes_id: 'minutes_1', expected_revision: 1 }, EXTERNAL, CONTEXT)).rejects.toBe(failure);

    expect(registry.find_calls).toBe(2);
    expect(calls.get_meeting).toBe(0);
    expect(registry.registered).toEqual([]);
  });

  it('save_version (external): an idempotency_conflict bound to another minutes_id is not recovered as success', async () => {
    const failure = new CoreFailure('idempotency_conflict');
    const { core, calls } = stubCore({ save_version: async () => { throw failure; } });
    const registry = new RecordingRegistry([
      undefined,
      { meeting_id: 'meeting_1', minutes_id: 'minutes_other', version_id: 'minutes_other_v1' },
    ]);
    const controller = controllerWith(core, registry);

    await expect(controller.save_version({ minutes_id: 'minutes_1', expected_revision: 1 }, EXTERNAL, CONTEXT)).rejects.toBe(failure);

    expect(calls.get_meeting).toBe(0);
    expect(registry.registered).toEqual([]);
  });

  it('save_version (external): a core response missing the saved document is an error and registers nothing', async () => {
    const { core, calls } = stubCore({ save_version: async () => detail(['minutes_unrelated']) });
    const registry = new RecordingRegistry();
    const controller = controllerWith(core, registry);

    await expect(controller.save_version({ minutes_id: 'minutes_1', expected_revision: 1 }, EXTERNAL, CONTEXT))
      .rejects.toMatchObject({ name: 'MeetingMinutesStorageControllerError', code: 'storage_unavailable' });

    expect(calls.save_version).toBe(1);
    expect(registry.registered).toEqual([]);
  });

  it('create_minutes (external): a core response without a new document registers nothing', async () => {
    // "before" and "after" snapshots contain the same minutes, so no new document can be identified.
    const { core } = stubCore({ create_minutes: async () => detail(['minutes_1']) });
    const registry = new RecordingRegistry();
    const controller = controllerWith(core, registry);

    await expect(controller.create_minutes('meeting_1', { expected_revision: 1 }, EXTERNAL, CONTEXT))
      .rejects.toMatchObject({ code: 'storage_unavailable' });
    expect(registry.registered).toEqual([]);
  });

  it.each([
    {
      label: 'denied registration',
      register: async (): Promise<MeetingMinutesRegisterResult> => ({ status: 'denied', reason: 'acl says no', capabilities: CAPABILITIES }),
      code: 'source_denied',
      message: 'acl says no',
    },
    {
      label: 'adapter exception',
      register: async (): Promise<MeetingMinutesRegisterResult> => { throw new Error('adapter down'); },
      code: 'source_unavailable',
      message: 'The configured adapter could not register the external source',
    },
    {
      label: 'provider mismatch',
      register: async (): Promise<MeetingMinutesRegisterResult> => ({ status: 'registered', reference: reference({ provider: 'other' }), capabilities: CAPABILITIES }),
      code: 'storage_unavailable',
      message: 'The adapter returned a provider different from its binding',
    },
  ])('save_version (external): $label stops before the core save and the registry', async ({ register, code, message }) => {
    const { core, calls } = stubCore();
    const registry = new RecordingRegistry();
    const controller = controllerWith(core, registry, stubAdapter({ register }));

    const error = await controller.save_version({ minutes_id: 'minutes_1', expected_revision: 1 }, EXTERNAL, CONTEXT).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(MeetingMinutesStorageControllerError);
    expect(error).toMatchObject({ code, message });
    expect(calls.save_version).toBe(0);
    expect(registry.find_calls).toBe(0);
    expect(registry.registered).toEqual([]);
  });

  it('rebind (native): an unreadable external current version does not write a native successor', async () => {
    const source: MeetingMinutesControllerSourceRef = { provider: PROVIDER, locator: 'minutes/1.txt', revision: 'rev-1', digest: 'sha256:0000' };
    const current: MeetingMinutesControllerDetail = {
      ...detail(),
      versions: [{ version_id: 'minutes_1_v1', minutes_id: 'minutes_1', meeting_id: 'meeting_1', source_ref: source }],
    };
    const { core, calls } = stubCore({
      get_meeting: async () => current,
      get_version: async () => current.versions[0],
    });
    const registry = new RecordingRegistry();
    const adapter = stubAdapter({
      read_source: async () => ({ status: 'denied', reason: 'revoked', capabilities: CAPABILITIES }),
    });
    const controller = controllerWith(core, registry, adapter);

    await expect(controller.rebind({ meeting_id: 'meeting_1', minutes_id: 'minutes_1', expected_revision: 1 }, { kind: 'native' }, CONTEXT))
      .rejects.toMatchObject({ code: 'source_denied', message: 'revoked' });
    expect(calls.save_version).toBe(0);
  });

  it('confirm_version: a digest mismatch on re-read does not write the core confirmation', async () => {
    const source: MeetingMinutesControllerSourceRef = { provider: PROVIDER, locator: 'minutes/1.txt', revision: 'rev-1', digest: 'sha256:not-the-body' };
    const version: MeetingMinutesControllerVersionRecord = { version_id: 'minutes_1_v1', minutes_id: 'minutes_1', meeting_id: 'meeting_1', source_ref: source };
    const { core, calls } = stubCore({ get_version: async () => version });
    const adapter = stubAdapter({
      read_source: async () => ({ status: 'available', reference: reference(), body: 'changed body', capabilities: CAPABILITIES }),
    });
    const controller = controllerWith(core, new RecordingRegistry(), adapter);

    await expect(controller.confirm_version({ meeting_id: 'meeting_1', minutes_id: 'minutes_1', version_id: 'minutes_1_v1', expected_revision: 1 }, CONTEXT))
      .rejects.toMatchObject({ code: 'source_changed' });
    expect(calls.confirm_version).toBe(0);
  });
});
