import {
  CanonicalTaskError,
  CanonicalTaskService,
  type CanonicalTaskContext,
  type CanonicalTaskCreateInput,
  type CanonicalTaskListFilters,
  type CanonicalTaskPolicy,
  type CanonicalTaskRepository,
  type CanonicalTaskServiceOptions,
} from './canonical-task-service.js';
import { canonicalTaskIsVisible } from './canonical-task-visibility.js';

type ProjectRepository = Pick<CanonicalTaskRepository,
  'list' | 'get' | 'findByIdempotencyKey' | 'create' | 'createWithAudit' | 'requiresReadiness'>;

export interface CanonicalTaskProjectBinding extends Omit<CanonicalTaskServiceOptions, 'repository' | 'policy'> {
  /** The repository must restrict every operation, including counts and replay lookup, to the resolved grant. */
  repository: ProjectRepository;
  projectCodes: readonly string[];
  /** Verified caller identities eligible to read an assigned Task with partial grant overlap. */
  assigneePersonIds?: readonly string[];
  policy: CanonicalTaskPolicy;
}

export interface CanonicalTaskProjectServiceOptions {
  /** Resolve authenticated project grants and bind the corresponding repository and policy. */
  resolveBinding(context: CanonicalTaskContext): Promise<CanonicalTaskProjectBinding>;
}

export class CanonicalTaskProjectService {
  constructor(private readonly options: CanonicalTaskProjectServiceOptions) {}

  async listProjectTasks(filters: CanonicalTaskListFilters, context: CanonicalTaskContext) {
    return (await this.createKernel(context)).listTasks(filters, context);
  }

  async getProjectTask(taskId: string, context: CanonicalTaskContext) {
    return (await this.createKernel(context)).getTask(taskId, context);
  }

  async createProjectTask(input: CanonicalTaskCreateInput, context: CanonicalTaskContext) {
    return (await this.createKernel(context)).createTask(input, context);
  }

  private async createKernel(context: CanonicalTaskContext): Promise<CanonicalTaskService> {
    const { projectCodes, assigneePersonIds = [], policy, repository, ...options } = await this.options.resolveBinding(context);
    const grant = new Set(projectCodes);
    const assertGranted: (codes: unknown) => asserts codes is string[] = (codes) => {
      if (!Array.isArray(codes) || codes.length === 0 || codes.some((code) => !grant.has(code))) {
        throw new CanonicalTaskError('task_project_scope_violation', 'Task projects are outside the verified grant', 403);
      }
    };
    assertGranted(projectCodes);
    if (projectCodes.some((code) => typeof code !== 'string' || !code.trim() || code === '*')) {
      throw new CanonicalTaskError('task_project_scope_violation', 'Verified project grants are invalid', 403);
    }
    const unsupported = async (): Promise<never> => {
      throw new CanonicalTaskError('task_project_operation_unavailable', 'Project operation is unavailable', 503);
    };
    return new CanonicalTaskService({
      ...options,
      repository: {
        requiresReadiness: repository.requiresReadiness,
        list: repository.list.bind(repository),
        get: repository.get.bind(repository),
        findByIdempotencyKey: repository.findByIdempotencyKey.bind(repository),
        create: repository.create.bind(repository),
        createWithAudit: repository.createWithAudit?.bind(repository),
        search: unsupported,
        update: unsupported,
        delete: unsupported,
      },
      policy: {
        normalizeContext: policy.normalizeContext?.bind(policy),
        async authorize(request) {
          if (request.action === 'create') {
            assertGranted((request.input as CanonicalTaskCreateInput).project_codes);
          }
          if (request.task && !canonicalTaskIsVisible(request.task, {
            grantedProjectCodes: projectCodes,
            ownedProjectCodes: projectCodes,
            personIds: assigneePersonIds,
            requireAllProjects: true,
          })) {
            throw new CanonicalTaskError('task_not_found', 'Task not found', 404);
          }
          await policy.authorize(request);
        },
        async scopeFilters(request) {
          const requested = request.filters.projectCodes;
          const selected = Array.isArray(requested) && requested.length > 0 ? requested : [...grant];
          assertGranted(selected);
          const scoped = await policy.scopeFilters?.({ ...request, filters: { ...request.filters, projectCodes: selected } });
          const effective = scoped?.projectCodes ?? selected;
          assertGranted(effective);
          if (effective.some((code) => !selected.includes(code))) {
            throw new CanonicalTaskError('task_project_scope_violation', 'Scoped filters expand the requested projects', 403);
          }
          return { ...scoped, projectCodes: effective };
        },
      },
    });
  }
}
