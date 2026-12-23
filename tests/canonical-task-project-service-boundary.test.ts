import { describe, expect, it, vi } from 'vitest';
import {
  CanonicalTaskProjectService,
  type CanonicalTaskProjectBinding,
} from '../src/canonical-task-project-service.js';
import type {
  CanonicalTaskContext,
  CanonicalTaskListFilters,
  CanonicalTaskPage,
  CanonicalTaskPolicy,
  CanonicalTaskRepository,
  CanonicalTaskRecord,
} from '../src/canonical-task-service.js';

type ProjectRepository = Pick<CanonicalTaskRepository,
  'list' | 'get' | 'findByIdempotencyKey' | 'create' | 'createWithAudit' | 'requiresReadiness'>;

const context = (overrides: Partial<CanonicalTaskContext> = {}): CanonicalTaskContext => ({
  principal: { type: 'person', id: 'user-1' },
  authSource: 'bearer',
  ...overrides,
});

const createContext = (idempotencyKey = 'create-key'): CanonicalTaskContext =>
  context({ idempotencyKey });

function task(overrides: Partial<CanonicalTaskRecord> = {}): CanonicalTaskRecord {
  return {
    id: 'task-1',
    record_kind: 'work',
    version: 1,
    title: 'Synthetic task',
    status: 'pending',
    priority: 'medium',
    project_codes: ['alpha'],
    ...overrides,
  };
}

function createFakeStore(initialPage: CanonicalTaskPage = { items: [], totalCount: 0 }) {
  const tasks = new Map<string, CanonicalTaskRecord>();
  const listCalls: CanonicalTaskListFilters[] = [];
  const getCalls: string[] = [];
  const createCalls: Record<string, unknown>[] = [];
  let page = initialPage;
  let nextId = 1;

  const repository: ProjectRepository = {
    async list(filters) {
      listCalls.push(structuredClone(filters));
      return page;
    },
    async get(taskId) {
      getCalls.push(taskId);
      const found = tasks.get(taskId);
      return found ? structuredClone(found) : null;
    },
    async findByIdempotencyKey() {
      return null;
    },
    async create(input) {
      createCalls.push(structuredClone(input));
      const now = '2026-01-01T00:00:00.000Z';
      const created = {
        ...structuredClone(input),
        id: `task-${nextId++}`,
        version: 1,
        created_at: now,
        updated_at: now,
      } as CanonicalTaskRecord;
      tasks.set(created.id, created);
      return structuredClone(created);
    },
  };

  return {
    repository,
    tasks,
    listCalls,
    getCalls,
    createCalls,
    setPage(next: CanonicalTaskPage) {
      page = next;
    },
  };
}

type FakeStore = ReturnType<typeof createFakeStore>;

function createService(
  store: FakeStore = createFakeStore(),
  binding: Partial<CanonicalTaskProjectBinding> = {},
) {
  const policy: CanonicalTaskPolicy = {
    authorize: vi.fn(),
    scopeFilters: vi.fn(({ filters }) => filters),
  };
  const resolveBinding = vi.fn(async () => ({
    projectCodes: ['alpha', 'beta'],
    assigneePersonIds: ['user-1'],
    repository: store.repository,
    policy,
    ...binding,
  }));
  const service = new CanonicalTaskProjectService({ resolveBinding });
  return { service, store, policy, resolveBinding };
}

describe('CanonicalTaskProjectService boundary', () => {
  describe('project filtering', () => {
    it('scopes an unfiltered list to every verified project code', async () => {
      const { service, store } = createService();

      const page = await service.listProjectTasks({}, context());

      expect(page.items).toEqual([]);
      expect(page.totalCount).toBe(0);
      expect(store.listCalls).toHaveLength(1);
      expect(store.listCalls[0]?.projectCodes).toEqual(['alpha', 'beta']);
    });

    it('forwards only the requested granted project code to the store', async () => {
      const { service, store } = createService();

      await service.listProjectTasks({ projectCode: 'beta' }, context());
      await service.listProjectTasks({ project_code: 'alpha' }, context());

      expect(store.listCalls.map((call) => call.projectCodes)).toEqual([['beta'], ['alpha']]);
    });

    it('normalizes comma-separated filters and deduplicates project codes', async () => {
      const { service, store } = createService();

      await service.listProjectTasks({ projectCodes: 'alpha, beta,alpha' }, context());

      expect(store.listCalls[0]?.projectCodes).toEqual(['alpha', 'beta']);
    });

    it('rejects a requested project outside the verified grant without touching the store', async () => {
      const { service, store } = createService();

      await expect(service.listProjectTasks({ projectCode: 'outside' }, context()))
        .rejects.toMatchObject({ code: 'task_project_scope_violation', status: 403 });
      expect(store.listCalls).toHaveLength(0);
    });

    it.each([
      ['empty', []],
      ['wildcard', ['*']],
      ['blank', ['']],
      ['whitespace', ['   ']],
      ['non-string', [42]],
    ])('rejects %s verified project grants before reading the store', async (_name, projectCodes) => {
      const store = createFakeStore();
      const { service } = createService(store, {
        projectCodes: projectCodes as unknown as readonly string[],
      });

      await expect(service.listProjectTasks({}, context()))
        .rejects.toMatchObject({ code: 'task_project_scope_violation', status: 403 });
      expect(store.listCalls).toHaveLength(0);
    });

    it('rejects policy scoping that expands the requested projects', async () => {
      const { service, store } = createService(createFakeStore(), {
        policy: {
          authorize: vi.fn(),
          scopeFilters: async () => ({ projectCodes: ['alpha', 'beta'] }),
        },
      });

      await expect(service.listProjectTasks({ projectCode: 'alpha' }, context()))
        .rejects.toMatchObject({ code: 'task_project_scope_violation', status: 403 });
      expect(store.listCalls).toHaveLength(0);
    });

    it('rejects policy scoping that returns an ungranted or empty project list', async () => {
      for (const scoped of [['alpha', 'outside'], []]) {
        const { service, store } = createService(createFakeStore(), {
          policy: {
            authorize: vi.fn(),
            scopeFilters: async () => ({ projectCodes: scoped }),
          },
        });
        await expect(service.listProjectTasks({ projectCode: 'alpha' }, context()))
          .rejects.toMatchObject({ code: 'task_project_scope_violation', status: 403 });
        expect(store.listCalls).toHaveLength(0);
      }
    });

    it('uses the verified grant when policy scoping adds no project override', async () => {
      const { service, store } = createService(createFakeStore(), {
        policy: {
          authorize: vi.fn(),
          scopeFilters: async () => undefined,
        },
      });

      await service.listProjectTasks({}, context());

      expect(store.listCalls[0]?.projectCodes).toEqual(['alpha', 'beta']);
    });
  });

  describe('empty results', () => {
    it('returns an empty page when the store has no matching tasks', async () => {
      const store = createFakeStore({ items: [], totalCount: 0, readStatus: 'complete' });
      const { service } = createService(store);

      const page = await service.listProjectTasks({ projectCode: 'alpha' }, context());

      expect(page).toMatchObject({
        items: [],
        totalCount: 0,
        total_count: 0,
        countStatus: 'exact',
        readStatus: 'complete',
        warnings: [],
      });
    });

    it('returns task_not_found for a missing task without authorizing it', async () => {
      const { service, store, policy } = createService();

      await expect(service.getProjectTask('missing-task', context()))
        .rejects.toMatchObject({ code: 'task_not_found', status: 404 });
      expect(store.getCalls).toEqual(['missing-task']);
      expect(policy.authorize).not.toHaveBeenCalled();
    });

    it('hides a mixed-project task assigned to another person', async () => {
      const store = createFakeStore();
      store.tasks.set('task-1', task({
        project_codes: ['alpha', 'outside'],
        assignee_person_id: 'other-user',
      }));
      const { service, policy } = createService(store);

      await expect(service.getProjectTask('task-1', context()))
        .rejects.toMatchObject({ code: 'task_not_found', status: 404 });
      expect(policy.authorize).not.toHaveBeenCalled();
    });

    it('shows a mixed-project task to a verified assignee', async () => {
      const store = createFakeStore();
      store.tasks.set('task-1', task({
        project_codes: ['alpha', 'outside'],
        assignee_person_id: 'user-1',
      }));
      const { service, policy } = createService(store);

      await expect(service.getProjectTask('task-1', context()))
        .resolves.toMatchObject({ id: 'task-1' });
      expect(policy.authorize).toHaveBeenCalledWith(expect.objectContaining({ action: 'read' }));
    });
  });

  describe('invalid arguments', () => {
    it.each([
      ['missing', undefined],
      ['null', null],
      ['without principal', {}],
      ['with invalid principal', { principal: { type: 'unknown', id: 'user-1' } }],
    ])('rejects a %s context with unauthenticated_context', async (_name, badContext) => {
      const { service, store } = createService();

      await expect(service.listProjectTasks({}, badContext as unknown as CanonicalTaskContext))
        .rejects.toMatchObject({ code: 'unauthenticated_context', status: 401 });
      expect(store.listCalls).toHaveLength(0);
    });

    it.each([
      { projectCodes: [''] },
      { projectCodes: ['   '] },
      { projectCode: '   ' },
      { projectCodes: [1] },
      { projectCodes: ['x'.repeat(101)] },
    ])('rejects malformed project filters %j before reading the store', async (filters) => {
      const { service, store } = createService();

      await expect(service.listProjectTasks(filters, context()))
        .rejects.toMatchObject({ code: 'validation_failed', status: 422 });
      expect(store.listCalls).toHaveLength(0);
    });

    it.each(['', '   ', null, undefined])('rejects malformed task id %j before reading the store', async (taskId) => {
      const { service, store } = createService();

      await expect(service.getProjectTask(taskId as unknown as string, context()))
        .rejects.toMatchObject({ code: 'validation_error', status: 400 });
      expect(store.getCalls).toHaveLength(0);
    });

    it('requires an idempotency key and title when creating a project task', async () => {
      const { service, store } = createService();

      await expect(service.createProjectTask(
        { title: 'Scoped task', project_codes: ['alpha'] },
        context(),
      )).rejects.toMatchObject({ code: 'validation_error', status: 400 });
      await expect(service.createProjectTask(
        { project_codes: ['alpha'] } as never,
        createContext(),
      )).rejects.toMatchObject({ code: 'validation_error', status: 400 });
      expect(store.createCalls).toHaveLength(0);
    });

    it.each([
      ['omitted', undefined],
      ['empty', []],
      ['outside grant', ['outside']],
      ['wildcard', ['*']],
    ])('rejects create with %s project codes', async (_name, projectCodes) => {
      const { service, store, policy } = createService();

      await expect(service.createProjectTask(
        { title: 'Scoped task', ...(projectCodes === undefined ? {} : { project_codes: projectCodes }) },
        createContext(),
      )).rejects.toMatchObject({ code: 'task_project_scope_violation', status: 403 });
      expect(store.createCalls).toHaveLength(0);
      expect(policy.authorize).not.toHaveBeenCalled();
    });

    it('rejects malformed create project codes as validation errors', async () => {
      const { service, store } = createService();

      await expect(service.createProjectTask(
        { title: 'Scoped task', project_codes: [''] },
        createContext(),
      )).rejects.toMatchObject({ code: 'validation_failed', status: 422 });
      expect(store.createCalls).toHaveLength(0);
    });

    it('creates only when every supplied project code is granted', async () => {
      const { service, store, policy } = createService();

      const created = await service.createProjectTask(
        { title: 'Scoped task', project_codes: ['alpha'] },
        createContext(),
      );

      expect(created).toMatchObject({ title: 'Scoped task', project_codes: ['alpha'] });
      expect(store.createCalls).toHaveLength(1);
      expect(policy.authorize).toHaveBeenCalledWith(expect.objectContaining({ action: 'create' }));
    });

    it('passes the caller context to resolveBinding for every operation', async () => {
      const store = createFakeStore();
      store.tasks.set('task-1', task());
      const { service, resolveBinding } = createService(store);
      const callerContext = context({ idempotencyKey: 'binding-key' });

      await service.listProjectTasks({ projectCode: 'alpha' }, callerContext);
      await service.getProjectTask('task-1', callerContext);
      await service.createProjectTask(
        { title: 'Scoped task', project_codes: ['alpha'] },
        callerContext,
      );

      expect(resolveBinding).toHaveBeenCalledTimes(3);
      for (const call of resolveBinding.mock.calls) {
        expect(call[0]).toBe(callerContext);
      }
    });
  });
});
