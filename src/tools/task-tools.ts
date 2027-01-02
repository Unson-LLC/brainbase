import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { listTasksRequest, listTasksTool, readListTasksResponse } from '../canonical-task-list-tools.js';
import { TASK_EXECUTION_MODES } from '../canonical-task-execution-mode.js';
export { addTaskCommentTool, listTaskCommentsTool } from '../canonical-task-comment-tools.js';
export { linkTasksTool } from '../canonical-task-relation-tools.js';

/**
 * Canonical Task tools.
 *
 * Thin client over the companion task API (/api/companion/tasks) on the
 * Canonical Task store (Lightsail). Business rules (validation, versioning,
 * transitions) live server-side; this module only shapes requests and
 * preserves structured error states.
 *
 * delete_task removes the row permanently (ADR-016 single-writer delete). It
 * requires the current expected_version and an idempotency key like the other
 * writes; cancellation remains the reversible lifecycle change.
 */

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface TaskToolDependencies {
  /** Canonical Task API base URL (e.g. https://brainbase.example.com) */
  apiUrl: string;
  /** bbsvc_ service token for the companion task API. Missing token → unavailable. */
  token?: string;
  /**
   * Person token of the launch or request. When present it replaces `token`;
   * the server scopes the person by organization and membership and audits
   * the person. Never falls back to `token`.
   */
  getPersonToken?: () => Promise<string>;
  /**
   * Caller token only when the verified principal is an agent credential.
   * create_task and get_task use the agent Task boundary with this token and never
   * falls back to the person or service token.
   */
  getAgentTaskToken?: () => Promise<string | null>;
  fetch?: FetchLike;
  requestId?: () => string;
}

export interface TaskToolResult {
  status: 'ok' | 'unavailable' | 'error';
  task?: Record<string, unknown>;
  page?: Record<string, unknown>;
  /** The canonical outcome readback, preserved without inferring completion or review. */
  outcome?: Record<string, unknown>;
  /** The canonical human delegation response, including its readback fields. */
  delegation?: Record<string, unknown> | null;
  /** Agent Task creation readback: who acted for whom on which operation. */
  actor?: Record<string, unknown>;
  operation_id?: string;
  /** Agent queue readback: the queue response body, preserved as returned. */
  queue?: Record<string, unknown>;
  /** Human approval readback: the recorded (or replayed) approval body. */
  approval?: Record<string, unknown>;
  /** Missing caller-input fields detected on create_task (requester_person_id, assignee). */
  missing_fields?: string[];
  /** Caller-supplied field names that were ignored because the tool does not use them. */
  unused_fields?: string[];
  error?: { code: string; message: string; http_status?: number; details?: unknown };
}

const TASK_PRIORITIES = new Set(['low', 'medium', 'high', 'urgent']);
const TASK_TRANSITION_STATUSES = new Set(['pending', 'in_progress', 'waiting', 'completed', 'cancelled']);
export const AGENT_QUEUE_TOOL_NAMES = new Set(['list_my_tasks', 'claim_next', 'claim_task', 'renew_claim', 'update_status', 'attach_evidence']);
// Org authorizes claim-by-id with the claim_next tool scope; no credential has a
// claim_task scope, so claim_task is listed only when claim_next is granted.
export function agentQueueToolVisible(toolName: string, scopeToolNames: readonly string[]): boolean {
  if (toolName === 'claim_task') return scopeToolNames.includes('claim_next');
  return scopeToolNames.includes(toolName);
}

const TASK_TOOL_NAMES = new Set([
  'get_task', 'get_task_outcome', 'list_tasks', 'create_task', 'update_task', 'transition_task', 'delete_task',
  'record_approval', ...AGENT_QUEUE_TOOL_NAMES,
]);
const TASK_READ_TOOL_NAMES = new Set(['get_task', 'get_task_outcome', 'list_tasks']);
const HUMAN_TASK_DELEGATION_TOOL_NAMES = new Set(['create_task_delegation', 'read_task_delegation']);
const HUMAN_TASK_DELEGATION_READ_TOOL_NAMES = new Set(['read_task_delegation']);
const CANONICAL_AGENT_TOOL_NAMES = new Set([
  'agent_task_read', 'agent_task_run_bind', 'agent_task_submit_outcome', 'agent_task_outcome_read', 'agent_task_reviews_read',
]);
const RESERVED_IDEMPOTENCY_PREFIXES = ['api:', 'workflow:'];

const delegationResourceSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    project_code: { type: 'string', minLength: 1 },
    resource_id: { type: 'string', minLength: 1 },
    operations: { type: 'array', items: { type: 'string', enum: ['read', 'write'] }, minItems: 1, maxItems: 2 },
    tool_name: { type: 'string', enum: [...CANONICAL_AGENT_TOOL_NAMES] },
  },
  required: ['project_code', 'resource_id'],
} as const;

const requesterPersonIdPattern = /^per_\S+$/u;
const requesterPersonIdSchema = { type: 'string', pattern: requesterPersonIdPattern.source, description: 'Optional person ID of the requester (per_...). Required for tasks awaiting approval.' } as const;

const completionContractSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    goal: { type: 'string', minLength: 1, maxLength: 2000 },
    criteria: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' },
          condition: { type: 'string', minLength: 1, maxLength: 2000 },
        },
        required: ['id', 'condition'],
      },
    },
  },
  required: ['goal', 'criteria'],
} as const;

const nullableCompletionContractSchema = {
  anyOf: [completionContractSchema, { type: 'null' }],
} as const;

/** Task reads permitted by the host's verified human meeting/Graph read grant. */
export const HUMAN_OAUTH_GRAPH_TASK_READ_TOOL_NAMES: ReadonlySet<string> = new Set(['list_tasks', 'get_task']);

export const taskTools: Tool[] = [
  {
    name: 'get_task',
    description: 'Read one Canonical Task, including its current version, from the Brainbase task store.',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: 'Canonical Task ID (ct1....).' },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'get_task_outcome',
    description:
      'Read the canonical outcome readback for one Task through the existing scoped task API. '
      + 'The server response is returned as-is; an empty submissions list is a successful empty outcome, not an error. '
      + 'This read does not infer completion or human review and never writes to the Task. '
      + 'For a delegated Task, the latest submission proves completion when every completion criterion has evidence bound to the current contract '
      + 'and nothing is missing or unconfirmed; transition_task to completed then succeeds without human acceptance, '
      + 'unless the contract contains the human-acceptance criterion.',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: 'Canonical Task ID (ct1....).' },
        project_code: { type: 'string', description: 'Authorized project code used to scope the outcome read.' },
      },
      required: ['task_id', 'project_code'],
    },
  },
  {
    name: 'create_task_delegation',
    description:
      'Register a typed AI delegation for one Canonical Task through the existing human-authenticated companion API. '
      + 'This requires the caller\'s person connection session; service tokens are never used as a fallback. '
      + 'It records the delegation only and never starts a run, submits an outcome, reviews an outcome, or completes the Task.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task_id: { type: 'string', minLength: 1, description: 'Canonical Task ID.' },
        project_code: { type: 'string', minLength: 1, description: 'Exact project scope of the Task.' },
        agent_member_id: { type: 'string', minLength: 1, description: 'Canonical agent member ID (agent_...).' },
        human_owner_id: { type: 'string', minLength: 1, description: 'Canonical human owner ID.' },
        contract_id: { type: 'string', minLength: 1, description: 'Human-approved delegation contract ID.' },
        contract_version: { type: 'integer', minimum: 1 },
        allowed_resources: {
          type: 'array', minItems: 1, maxItems: 100, items: delegationResourceSchema,
          description: 'Exact project resources and optional read/write/tool ceilings; the API remains authoritative.',
        },
        allowed_actions: {
          type: 'array', minItems: 1, maxItems: 20,
          items: { type: 'string', minLength: 1 },
        },
        allowed_tools: {
          type: 'array', maxItems: 5,
          items: { type: 'string', enum: [...CANONICAL_AGENT_TOOL_NAMES] },
          description: 'Optional fixed agent MCP tool allowlist; omission stores an empty list.',
        },
        purpose: { type: 'string', minLength: 1, maxLength: 4000 },
        expected_outcome: { type: 'string', minLength: 1, maxLength: 4000 },
        reference_refs: {
          type: 'array', minItems: 1, maxItems: 100, items: delegationResourceSchema,
          description: 'Exact allowed project resource descriptors supporting the delegation context.',
        },
        due_at: { type: 'string', description: 'Optional ISO 8601 deadline.' },
        expires_at: { type: 'string', description: 'Future ISO 8601 expiry.' },
        expected_task_version: { type: 'integer', minimum: 1, description: 'Current Task version CAS.' },
        idempotency_key: {
          type: 'string',
          description: 'Optional retry key. Reserved api:/workflow: prefixes are rejected.',
        },
      },
      required: [
        'task_id', 'project_code', 'agent_member_id', 'human_owner_id', 'contract_id', 'contract_version',
        'allowed_resources', 'allowed_actions', 'purpose', 'expected_outcome', 'reference_refs',
        'expires_at', 'expected_task_version',
      ],
    },
  },
  {
    name: 'read_task_delegation',
    description:
      'Read the current typed delegation for one Canonical Task through the human-authenticated companion API. '
      + 'The response is a scoped readback and never infers agent permission, outcome acceptance, or Task completion.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task_id: { type: 'string', minLength: 1, description: 'Canonical Task ID.' },
        project_code: { type: 'string', minLength: 1, description: 'Exact project scope of the Task.' },
      },
      required: ['task_id', 'project_code'],
    },
  },
  listTasksTool,
  {
    name: 'create_task',
    description:
      'Create a Canonical Task in the Brainbase task store via the companion task API. '
      + 'This is the canonical write path for desk agents; do not mint tokens or call the API directly. '
      + 'Assignment is resolved server-side.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Task title (required, max 200 chars).' },
        description: { type: 'string' },
        priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] },
        requester_person_id: requesterPersonIdSchema,
        assignee: {
          type: 'string',
          description: 'Optional agent member id like agent_...; only the CEO and the task assigner agents may set it; the server decides.',
        },
        due_at: { type: 'string', description: 'Due date-time in ISO 8601 format.' },
        source_refs: {
          type: 'array',
          items: { type: 'object' },
          description: 'Optional source reference objects linking the task to its origin.',
        },
        project_codes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Project codes the task belongs to (e.g. ["brainbase"]). The task API validates them.',
        },
        purpose_label: {
          type: 'string',
          description: 'What the work is for, in a few words (one line, max 30 chars). Reuse a label already used in the project when one fits.',
        },
        execution_mode: { type: 'string', enum: ['agent_executable', 'record_only'], description: 'How this task is executed: agent_executable (default) or record_only.' },
        completion_contract: {
          ...completionContractSchema,
          description: 'Optional completion contract: one goal and 1 to 50 uniquely identified conditions. '
            + 'A delegated Task completes once an outcome proves every condition with evidence. '
            + 'Add a condition with id "human-acceptance" only when a person must accept the outcome before completion.',
        },
        idempotency_key: {
          type: 'string',
          description:
            'Optional idempotency key. Reuse the same key to make the create retry-safe. '
            + 'Prefixes "api:" and "workflow:" are reserved and rejected. Defaults to a generated mcp: key.',
        },
      },
      required: ['title'],
    },
  },
  {
    name: 'update_task',
    description:
      'Update fields (title, description, priority, assignee_person_id, waiting_on_person_id, due_at, project_codes, purpose_label) of an existing Canonical Task. '
      + 'Requires expected_version for optimistic concurrency; a version conflict returns a structured error. '
      + 'Status changes must use transition_task instead.',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: 'Canonical Task ID (ct1....).' },
        expected_version: { type: 'integer', minimum: 1 },
        title: { type: 'string' },
        description: { type: 'string' },
        priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] },
        assignee_person_id: {
          type: 'string',
          description: 'Canonical Graph Person ID. The task API verifies the person and normalizes the display name.',
        },
        waiting_on_person_id: {
          anyOf: [{ type: 'string' }, { type: 'null' }],
          description: 'Optional Graph person ID the task waits on. Pass null to clear it.',
        },
        due_at: { type: 'string', description: 'Due date-time in ISO 8601 format.' },
        project_codes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Replaces the task\'s project codes. An empty list clears them.',
        },
        purpose_label: {
          type: 'string',
          description: 'What the work is for, in a few words (one line, max 30 chars). An empty string clears it.',
        },
        execution_mode: { type: 'string', enum: ['agent_executable', 'record_only'], description: 'How this task is executed: agent_executable or record_only.' },
        completion_contract: {
          ...nullableCompletionContractSchema,
          description: 'Completion contract to replace. Pass null to clear it.',
        },
        source_refs_append: {
          type: 'array',
          items: { type: 'object' },
          description: 'Optional source reference objects to append. The task kernel validates their JSON shape.',
        },
        idempotency_key: { type: 'string', description: 'Optional idempotency key ("api:"/"workflow:" prefixes reserved).' },
      },
      required: ['task_id', 'expected_version'],
    },
  },
  {
    name: 'transition_task',
    description:
      'Transition a Canonical Task to pending, in_progress, waiting, completed, or cancelled. '
      + 'Requires expected_version for optimistic concurrency. waiting_on / review_at annotate waiting states; '
      + 'waiting_on stays required for waiting, and waiting_on_person_id optionally records the Graph person it waits on. '
      + 'cancelled is the reversible outcome; use delete_task only to remove a task permanently. '
      + 'For a Task with an active agent delegation, completed is accepted only when the server verifies that the latest outcome '
      + 'has evidence for every completion criterion of the current contract; otherwise it returns completion_evidence_required, '
      + 'completion_criteria_unmet, completion_contract_mismatch or outcome_review_blocks_completion and the Task stays open. '
      + 'A delegated Task without a completion contract, or with the human-acceptance criterion, returns human_completion_required.',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: 'Canonical Task ID (ct1....).' },
        expected_version: { type: 'integer', minimum: 1 },
        to_status: { type: 'string', enum: ['pending', 'in_progress', 'waiting', 'completed', 'cancelled'] },
        waiting_on: { type: 'string' },
        waiting_on_person_id: { type: 'string', description: 'Optional Graph person ID the waiting task waits on.' },
        review_at: { type: 'string', description: 'Review date-time in ISO 8601 format.' },
        idempotency_key: { type: 'string', description: 'Optional idempotency key ("api:"/"workflow:" prefixes reserved).' },
      },
      required: ['task_id', 'expected_version', 'to_status'],
    },
  },
  {
    name: 'delete_task',
    description:
      'Permanently delete a Canonical Task. This is not a status change and cannot be undone through the task API. '
      + 'Requires the current expected_version; a version conflict returns a structured error. '
      + 'Reuse the same idempotency_key to retry the same delete safely.',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: 'Canonical Task ID (ct1....).' },
        expected_version: { type: 'integer', minimum: 1 },
        idempotency_key: { type: 'string', description: 'Optional idempotency key ("api:"/"workflow:" prefixes reserved).' },
      },
      required: ['task_id', 'expected_version'],
    },
  },
  {
    name: 'record_approval',
    description:
      'Record a human approval decision for one Canonical Task through the companion API. '
      + 'Requires a CEO person session; agent credentials cannot use this tool.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task_id: { type: 'string', minLength: 1, description: 'Canonical Task ID.' },
        id: { type: 'string', description: 'Approval gate id, for example gate:deploy.' },
        decision: { type: 'string', enum: ['approved', 'scoped'] },
        intent: { type: 'string' },
        what: { type: 'string' },
        conditions: { type: 'string' },
        source: { type: 'string', description: 'Approval source, starting with "chat:".' },
        idempotency_key: { type: 'string', description: 'Optional idempotency key ("api:"/"workflow:" prefixes reserved).' },
      },
      required: ['task_id', 'id', 'decision', 'source'],
    },
  },
];

/**
 * The agent queue surface: only the calling agent's own assignments, through
 * the organization agent-only queue boundary under /api/companion.
 */
export const agentQueueTools: Tool[] = [
  {
    name: 'list_my_tasks',
    description:
      'List only this agent\'s own queue assignments, page by page. '
      + 'Follow next_cursor until it is null.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        statuses: {
          type: 'array',
          items: { type: 'string', enum: ['pending', 'in_progress', 'waiting', 'completed', 'cancelled'] },
          description: 'Optional status filter.',
        },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Page size, 1 to 50.' },
        cursor: { type: 'string', description: 'Opaque cursor from next_cursor.' },
      },
    },
  },
  {
    name: 'claim_next',
    description:
      'Claim the next Task assigned to this agent from its own queue. '
      + 'Returns status claimed or no_claimable_task. Reuse the same idempotency key to replay a claim.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        idempotency_key: { type: 'string', description: 'Optional operation id ("api:"/"workflow:" prefixes reserved).' },
      },
    },
  },
  {
    name: 'claim_task',
    description:
      'Claim one specific Task by id from this agent\'s own queue (for example, the Brainbase: <task id> of a merged PR). '
      + 'Uses the same permission as claim_next. Returns status claimed; refusals keep the server code '
      + '(already_claimed, not_claimable, claim_not_held, parallel_limit_reached, budget_cap_reached, '
      + 'budget_unconfigured, agent_scope_denied, task_queue_input_invalid). Reuse the same idempotency key to replay a claim.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task_id: { type: 'string', minLength: 1, description: 'Task ID.' },
        include_waiting: { type: 'boolean' },
        include_hold: { type: 'boolean' },
        idempotency_key: { type: 'string', description: 'Optional operation id ("api:"/"workflow:" prefixes reserved).' },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'renew_claim',
    description: 'Renew the claim lease for one Task in this agent\'s own queue.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task_id: { type: 'string', minLength: 1, description: 'Task ID.' },
        idempotency_key: { type: 'string', description: 'Optional idempotency key ("api:"/"workflow:" prefixes reserved).' },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'update_status',
    description:
      'Update the status of one Task in this agent\'s own queue. '
      + 'A blocked status requires waiting_on.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task_id: { type: 'string', minLength: 1, description: 'Task ID.' },
        expected_version: { type: 'integer', minimum: 1, description: 'Current Task version CAS.' },
        to_status: { type: 'string', enum: ['started', 'waiting_for_review', 'blocked', 'done'] },
        waiting_on: { type: 'string', description: 'Required when to_status is blocked.' },
        idempotency_key: { type: 'string', description: 'Optional idempotency key ("api:"/"workflow:" prefixes reserved).' },
      },
      required: ['task_id', 'expected_version', 'to_status'],
    },
  },
  {
    name: 'attach_evidence',
    description: 'Attach evidence to one Task in this agent\'s own queue.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task_id: { type: 'string', minLength: 1, description: 'Task ID.' },
        expected_version: { type: 'integer', minimum: 1, description: 'Current Task version CAS.' },
        kind: { type: 'string', enum: ['pull_request', 'ci', 'production_readback'] },
        ref: { type: 'object', description: 'Evidence reference object.' },
        idempotency_key: { type: 'string', description: 'Optional idempotency key ("api:"/"workflow:" prefixes reserved).' },
      },
      required: ['task_id', 'expected_version', 'kind', 'ref'],
    },
  },
];

/**
 * The agent-facing create_task schema. Assignment of an agent is now allowed
 * for authorized assigners and is decided by the server; approval, status and
 * completion-contract fields remain unavailable on the agent boundary.
 */
export const agentCreateTaskTool: Tool = {
  name: 'create_task',
  description:
    'Create one Canonical Task in the Brainbase task store as this agent credential. '
    + 'Requires exactly one project. Assignment of an agent is allowed for authorized assigners '
    + 'and decided by the server; approval, status and completion-contract fields are not available to agents.',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Task title (required, max 200 chars).' },
      project_codes: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        maxItems: 1,
        description: 'Exactly one destination project code.',
      },
      description: { type: 'string' },
      priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] },
      requester_person_id: requesterPersonIdSchema,
      assignee: {
        type: 'string',
        description: 'Optional agent member id like agent_...; only the CEO and the task assigner agents may set it; the server decides.',
      },
      due_at: { type: 'string', description: 'Due date-time in ISO 8601 format.' },
      source_refs: {
        type: 'array',
        items: { type: 'object' },
        description: 'Optional source reference objects linking the task to its origin.',
      },
      execution_mode: { type: 'string', enum: ['agent_executable', 'record_only'], description: 'How this task is executed: agent_executable (default) or record_only.' },
      idempotency_key: {
        type: 'string',
        description:
          'Optional operation id. Reuse the same key to make the create retry-safe. '
          + 'Prefixes "api:" and "workflow:" are reserved and rejected. Defaults to a generated mcp: key.',
      },
    },
    required: ['title', 'project_codes'],
  },
};

function optionalString(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${key} must be a non-empty string`);
  }
  return value.trim();
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = optionalString(args, key);
  if (value === null) throw new Error(`${key} is required`);
  return value;
}

function optionalEnum(args: Record<string, unknown>, key: string, allowed: Set<string>): string | null {
  const value = optionalString(args, key);
  if (value === null) return null;
  if (!allowed.has(value)) {
    throw new Error(`${key} must be one of: ${[...allowed].join(', ')}`);
  }
  return value;
}

function requiredVersion(args: Record<string, unknown>): number {
  const value = args.expected_version;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error('expected_version must be a positive integer');
  }
  return value;
}

function idempotencyKey(args: Record<string, unknown>, dependencies: TaskToolDependencies): string {
  const provided = optionalString(args, 'idempotency_key');
  if (provided !== null) {
    const reserved = RESERVED_IDEMPOTENCY_PREFIXES.find((prefix) => provided.startsWith(prefix));
    if (reserved) {
      throw new Error(`idempotency_key must not use the reserved prefix "${reserved}"`);
    }
    return provided;
  }
  return `mcp:${dependencies.requestId?.() || globalThis.crypto.randomUUID()}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value)
    && typeof value === 'object'
    && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function assertAllowedKeys(args: Record<string, unknown>, allowed: ReadonlySet<string>, toolName: string): void {
  const unsupported = Object.keys(args).filter((key) => !allowed.has(key));
  if (unsupported.length) {
    throw new Error(`${toolName} contains unsupported fields: ${unsupported.join(', ')}`);
  }
}

function positiveDelegationInteger(args: Record<string, unknown>, key: string): number {
  const value = args[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${key} must be a positive integer`);
  }
  return value;
}

function requiredBoundedString(args: Record<string, unknown>, key: string, maxLength = 4000): string {
  const value = requiredString(args, key);
  if (value.length > maxLength) throw new Error(`${key} must be ${maxLength} characters or less`);
  return value;
}

function delegationStringList(args: Record<string, unknown>, key: string, allowed?: ReadonlySet<string>): string[] {
  const value = args[key];
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`${key} must be a non-empty array of strings`);
  }
  const normalized = value.map((item) => (item as string).trim());
  if (new Set(normalized).size !== normalized.length) throw new Error(`${key} must not contain duplicates`);
  if (allowed && normalized.some((item) => !allowed.has(item))) {
    throw new Error(`${key} contains an unsupported value`);
  }
  return normalized;
}

type DelegationResource = Record<string, unknown>;

function delegationResourceList(
  args: Record<string, unknown>,
  key: string,
  projectCode: string,
): DelegationResource[] {
  const value = args[key];
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    throw new Error(`${key} must contain 1 to 100 resource descriptors`);
  }
  const normalized = value.map((candidate, index) => {
    if (!isPlainObject(candidate)) throw new Error(`${key}[${index}] must be an object`);
    const unsupported = Object.keys(candidate).filter((field) => !['project_code', 'resource_id', 'operations', 'tool_name'].includes(field));
    if (unsupported.length) throw new Error(`${key}[${index}] contains unsupported fields: ${unsupported.join(', ')}`);
    const resourceProjectCode = requiredString(candidate, 'project_code');
    const resourceId = requiredString(candidate, 'resource_id');
    if (resourceProjectCode !== projectCode) {
      throw new Error(`${key}[${index}] must identify the requested project`);
    }
    const result: DelegationResource = { project_code: resourceProjectCode, resource_id: resourceId };
    if (candidate.operations !== undefined) {
      if (!Array.isArray(candidate.operations) || candidate.operations.length === 0
        || candidate.operations.some((operation) => typeof operation !== 'string' || !['read', 'write'].includes(operation.trim()))) {
        throw new Error(`${key}[${index}].operations must contain read/write values`);
      }
      const operations = candidate.operations.map((operation) => (operation as string).trim());
      if (new Set(operations).size !== operations.length) throw new Error(`${key}[${index}].operations must not contain duplicates`);
      result.operations = operations;
    }
    if (candidate.tool_name !== undefined) {
      const toolName = requiredString(candidate, 'tool_name');
      if (!CANONICAL_AGENT_TOOL_NAMES.has(toolName)) throw new Error(`${key}[${index}].tool_name is unsupported`);
      result.tool_name = toolName;
    }
    return result;
  });
  const seen = new Set<string>();
  for (const resource of normalized) {
    const fingerprint = JSON.stringify(resource);
    if (seen.has(fingerprint)) throw new Error(`${key} must not contain duplicates`);
    seen.add(fingerprint);
  }
  return normalized;
}

function delegationTimestamp(args: Record<string, unknown>, key: string, { required = false, future = false } = {}): string | null {
  const value = optionalString(args, key);
  if (value === null) {
    if (required) throw new Error(`${key} is required`);
    return null;
  }
  if (!Number.isFinite(Date.parse(value))) throw new Error(`${key} must be a valid ISO 8601 date-time`);
  if (future && Date.parse(value) <= Date.now()) throw new Error(`${key} must be in the future`);
  return value;
}

interface TaskRequest {
  path: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: Record<string, unknown>;
}

function optionalStringList(args: Record<string, unknown>, key: string): string[] | null {
  const value = args[key];
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`${key} must be an array of non-empty strings`);
  }
  return value.length ? value.map((item) => item.trim()) : null;
}

/** Like optionalStringList, but keeps an empty list so an update can clear the field. */
function optionalReplacementList(args: Record<string, unknown>, key: string): string[] | null {
  const value = args[key];
  if (Array.isArray(value) && value.length === 0) return [];
  return optionalStringList(args, key);
}

function optionalSourceRefsAppend(args: Record<string, unknown>): Array<Record<string, unknown>> | undefined {
  const value = args.source_refs_append;
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => !isPlainObject(item))) {
    throw new Error('source_refs_append must be an array of plain objects');
  }
  return value as Array<Record<string, unknown>>;
}

type CompletionContract = {
  goal: string;
  criteria: Array<{ id: string; condition: string }>;
};

/**
 * Validate the transport shape while returning the original value unchanged.
 * The task API remains authoritative for normalization and persistence; this
 * guard only prevents malformed JSON from being sent by the MCP tool.
 */
function completionContractInput(
  args: Record<string, unknown>,
  key: string,
): CompletionContract | null | undefined {
  if (!(key in args)) return undefined;
  const value = args[key];
  if (value === null) return null;
  if (!isPlainObject(value)) {
    throw new Error('completion_contract must be an object or null');
  }
  const contract = value;
  if (Object.keys(contract).some((field) => !['goal', 'criteria'].includes(field))) {
    throw new Error('completion_contract contains unsupported fields');
  }
  if (typeof contract.goal !== 'string' || !contract.goal.trim() || contract.goal.length > 2000) {
    throw new Error('completion_contract.goal must be a non-empty string of 2000 characters or less');
  }
  if (!Array.isArray(contract.criteria) || contract.criteria.length < 1 || contract.criteria.length > 50) {
    throw new Error('completion_contract.criteria must contain 1 to 50 conditions');
  }
  const ids = new Set<string>();
  for (const candidate of Array.from(contract.criteria)) {
    if (!isPlainObject(candidate)) {
      throw new Error('completion_contract.criteria entries must be objects');
    }
    const criterion = candidate;
    if (Object.keys(criterion).some((field) => !['id', 'condition'].includes(field))) {
      throw new Error('completion_contract criterion contains unsupported fields');
    }
    if (
      typeof criterion.id !== 'string'
      || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(criterion.id)
      || ids.has(criterion.id)
    ) {
      throw new Error('completion_contract criterion id is invalid or duplicated');
    }
    if (typeof criterion.condition !== 'string' || !criterion.condition.trim() || criterion.condition.length > 2000) {
      throw new Error('completion_contract criterion condition must be a non-empty string of 2000 characters or less');
    }
    ids.add(criterion.id);
  }
  return value as CompletionContract;
}

function deleteTaskRequest(args: Record<string, unknown>): TaskRequest {
  const taskId = requiredString(args, 'task_id');
  return {
    path: `/api/companion/tasks/${encodeURIComponent(taskId)}`,
    method: 'DELETE',
    body: { expected_version: requiredVersion(args) },
  };
}

function getTaskRequest(args: Record<string, unknown>): TaskRequest {
  return { path: `/api/companion/tasks/${encodeURIComponent(requiredString(args, 'task_id'))}`, method: 'GET' };
}

function getTaskOutcomeRequest(args: Record<string, unknown>): TaskRequest {
  const taskId = requiredString(args, 'task_id');
  const projectCode = requiredString(args, 'project_code');
  const query = new URLSearchParams({ project_code: projectCode });
  return {
    path: `/api/companion/tasks/${encodeURIComponent(taskId)}/outcome?${query.toString()}`,
    method: 'GET',
  };
}

const CREATE_TASK_DELEGATION_KEYS = new Set([
  'task_id', 'project_code', 'agent_member_id', 'human_owner_id', 'contract_id', 'contract_version',
  'allowed_resources', 'allowed_actions', 'allowed_tools', 'purpose', 'expected_outcome', 'reference_refs',
  'due_at', 'expires_at', 'expected_task_version', 'idempotency_key',
]);
const READ_TASK_DELEGATION_KEYS = new Set(['task_id', 'project_code']);

function createTaskDelegationRequest(args: Record<string, unknown>): TaskRequest {
  assertAllowedKeys(args, CREATE_TASK_DELEGATION_KEYS, 'create_task_delegation');
  const taskId = requiredString(args, 'task_id');
  const projectCode = requiredString(args, 'project_code');
  const agentMemberId = requiredString(args, 'agent_member_id');
  if (!/^agent_[A-Za-z0-9._:-]+$/u.test(agentMemberId)) throw new Error('agent_member_id has an invalid format');
  const humanOwnerId = requiredString(args, 'human_owner_id');
  const contractId = requiredString(args, 'contract_id');
  const contractVersion = positiveDelegationInteger(args, 'contract_version');
  const allowedResources = delegationResourceList(args, 'allowed_resources', projectCode);
  const allowedActions = delegationStringList(args, 'allowed_actions');
  const allowedTools = args.allowed_tools === undefined || args.allowed_tools === null
    || (Array.isArray(args.allowed_tools) && args.allowed_tools.length === 0)
    ? []
    : delegationStringList({ allowed_tools: args.allowed_tools }, 'allowed_tools', CANONICAL_AGENT_TOOL_NAMES);
  if (allowedTools.length > CANONICAL_AGENT_TOOL_NAMES.size) throw new Error('allowed_tools contains too many values');
  const purpose = requiredBoundedString(args, 'purpose');
  const expectedOutcome = requiredBoundedString(args, 'expected_outcome');
  const referenceRefs = delegationResourceList(args, 'reference_refs', projectCode);
  const allowedResourceFingerprints = new Set(allowedResources.map((resource) => JSON.stringify(resource)));
  if (referenceRefs.some((reference) => !allowedResourceFingerprints.has(JSON.stringify(reference)))) {
    throw new Error('reference_refs must be explicitly allowed resources');
  }
  const dueAt = delegationTimestamp(args, 'due_at');
  const expiresAt = delegationTimestamp(args, 'expires_at', { required: true, future: true });
  if (dueAt && expiresAt && Date.parse(dueAt) > Date.parse(expiresAt)) {
    throw new Error('due_at must be before expires_at');
  }
  const expectedTaskVersion = positiveDelegationInteger(args, 'expected_task_version');
  return {
    path: `/api/companion/tasks/${encodeURIComponent(taskId)}/agent-delegations`,
    method: 'POST',
    body: {
      task_id: taskId,
      project_code: projectCode,
      agent_member_id: agentMemberId,
      human_owner_id: humanOwnerId,
      contract_id: contractId,
      contract_version: contractVersion,
      allowed_resources: allowedResources,
      allowed_actions: allowedActions,
      allowed_tools: allowedTools,
      purpose,
      expected_outcome: expectedOutcome,
      reference_refs: referenceRefs,
      ...(dueAt ? { due_at: dueAt } : {}),
      expires_at: expiresAt,
      expected_task_version: expectedTaskVersion,
    },
  };
}

function readTaskDelegationRequest(args: Record<string, unknown>): TaskRequest {
  assertAllowedKeys(args, READ_TASK_DELEGATION_KEYS, 'read_task_delegation');
  const taskId = requiredString(args, 'task_id');
  const projectCode = requiredString(args, 'project_code');
  const query = new URLSearchParams({ project_code: projectCode });
  return {
    path: `/api/companion/tasks/${encodeURIComponent(taskId)}/agent-delegation?${query.toString()}`,
    method: 'GET',
  };
}

function requesterFields(args: Record<string, unknown>) {
  const id = args.requester_person_id;
  if (id === undefined) return {};
  if (typeof id !== 'string' || !requesterPersonIdPattern.test(id)) throw new Error('requester_person_id must be a person ID starting with per_');
  return { requester_person_id: id };
}

function createTaskRequest(args: Record<string, unknown>): TaskRequest {
  const title = requiredString(args, 'title');
  if (title.length > 200) throw new Error('title must be 200 characters or less');
  const description = optionalString(args, 'description');
  const priority = optionalEnum(args, 'priority', TASK_PRIORITIES);
  const dueAt = optionalString(args, 'due_at');
  const sourceRefs = args.source_refs;
  if (
    sourceRefs !== undefined
    && (!Array.isArray(sourceRefs) || sourceRefs.some((item) => !item || typeof item !== 'object' || Array.isArray(item)))
  ) {
    throw new Error('source_refs must be an array of objects');
  }
  const projectCodes = optionalStringList(args, 'project_codes');
  const purposeLabel = optionalPurposeLabel(args);
  const completionContract = completionContractInput(args, 'completion_contract');
  const executionMode = optionalEnum(args, 'execution_mode', TASK_EXECUTION_MODES);
  const assignee = optionalBoundedAssignee(args, 'assignee');
  return {
    path: '/api/companion/tasks',
    method: 'POST',
    body: {
      title,
      ...(description ? { description } : {}),
      ...(priority ? { priority } : {}),
      ...(dueAt ? { due_at: dueAt } : {}),
      ...(sourceRefs ? { source_refs: sourceRefs } : {}),
      ...(projectCodes ? { project_codes: projectCodes } : {}),
      ...(purposeLabel ? { purpose_label: purposeLabel } : {}),
      ...(completionContract ? { completion_contract: completionContract } : {}),
      ...(executionMode ? { execution_mode: executionMode } : {}),
      ...requesterFields(args),
      ...(assignee ? { assignee_person_id: assignee } : {}),
    },
  };
}

/**
 * Agent credential calls use the organization agent boundary. It accepts one
 * project; assignment of an agent is allowed for authorized assigners.
 */
function createAgentTaskRequest(args: Record<string, unknown>, operationId: string): TaskRequest {
  if (!operationId.trim()) throw new Error('operation_id is required');
  const title = requiredString(args, 'title');
  if (title.length > 200) throw new Error('title must be 200 characters or less');
  const projectCodes = optionalStringList(args, 'project_codes') ?? [];
  if (projectCodes.length !== 1) {
    throw new Error('Agent Task creation requires exactly one project_codes entry');
  }
  const allowedFields = new Set([
    'title', 'project_codes', 'description', 'priority', 'assignee', 'requester_person_id', 'due_at', 'source_refs', 'execution_mode', 'idempotency_key',
  ]);
  const unsupported = Object.keys(args).filter((field) => !allowedFields.has(field));
  if (unsupported.length > 0) throw new Error(`Agent Task creation does not allow: ${unsupported.join(', ')}`);
  const description = optionalString(args, 'description');
  const priority = optionalEnum(args, 'priority', TASK_PRIORITIES);
  const assignee = optionalBoundedAssignee(args, 'assignee');
  const executionMode = optionalEnum(args, 'execution_mode', TASK_EXECUTION_MODES);
  const dueAt = optionalString(args, 'due_at');
  const sourceRefs = args.source_refs;
  if (
    sourceRefs !== undefined
    && (!Array.isArray(sourceRefs) || sourceRefs.some((item) => !item || typeof item !== 'object' || Array.isArray(item)))
  ) {
    throw new Error('source_refs must be an array of objects');
  }
  return {
    path: '/api/companion/agent-mcp/tasks',
    method: 'POST',
    body: {
      operation_id: operationId,
      project_code: projectCodes[0],
      title,
      ...(description ? { description } : {}),
      ...(priority ? { priority } : {}),
      ...requesterFields(args),
      ...(assignee ? { assignee } : {}),
      ...(dueAt ? { due_at: dueAt } : {}),
      ...(sourceRefs ? { source_refs: sourceRefs } : {}),
      ...(executionMode ? { execution_mode: executionMode } : {}),
    },
  };
}

/** A purpose label: one line of at most 30 characters. '' stays '' so an update can clear it; absent is null. */
function optionalPurposeLabel(args: Record<string, unknown>): string | null {
  const value = args.purpose_label;
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error('purpose_label must be a string');
  const label = value.trim();
  if (/[\u0000-\u001f\u007f]/u.test(label)) throw new Error('purpose_label must be a single line');
  if (label.length > 30) throw new Error('purpose_label must be 30 characters or less');
  return label;
}

function optionalBoundedAssignee(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error(`${key} must be a non-empty string`);
  const assignee = value.trim();
  if (!assignee || assignee.length > 200) {
    throw new Error(`${key} must be a non-empty string of 200 characters or less`);
  }
  return assignee;
}

const CREATE_TASK_KEYS = new Set([
  'title', 'description', 'priority', 'requester_person_id', 'assignee', 'due_at',
  'source_refs', 'project_codes', 'purpose_label', 'execution_mode', 'completion_contract', 'idempotency_key',
]);
const UPDATE_TASK_KEYS = new Set([
  'task_id', 'expected_version', 'title', 'description', 'priority', 'assignee_person_id',
  'waiting_on_person_id', 'due_at', 'project_codes', 'purpose_label', 'execution_mode',
  'completion_contract', 'source_refs_append', 'idempotency_key',
]);

function collectUnusedFields(args: Record<string, unknown>, allowed: ReadonlySet<string>): string[] {
  return Object.keys(args).filter((key) => !allowed.has(key) && args[key] !== undefined);
}

function createMissingFields(args: Record<string, unknown>): string[] {
  const missing: string[] = [];
  if (args.requester_person_id === undefined) missing.push('requester_person_id');
  if (args.assignee === undefined || args.assignee === null) missing.push('assignee');
  return missing;
}

function nullableString(args: Record<string, unknown>, key: string): string | null | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${key} must be a non-empty string or null`);
  return value.trim();
}

function updateTaskRequest(args: Record<string, unknown>): TaskRequest {
  const taskId = requiredString(args, 'task_id');
  const expectedVersion = requiredVersion(args);
  if (args.source_refs !== undefined && args.source_refs_append !== undefined) {
    throw new Error('source_refs cannot be combined with source_refs_append');
  }
  const title = optionalString(args, 'title');
  if (title !== null && title.length > 200) throw new Error('title must be 200 characters or less');
  const description = optionalString(args, 'description');
  const priority = optionalEnum(args, 'priority', TASK_PRIORITIES);
  const assigneePersonId = optionalString(args, 'assignee_person_id');
  const waitingOnPersonId = nullableString(args, 'waiting_on_person_id');
  const dueAt = optionalString(args, 'due_at');
  const projectCodes = optionalReplacementList(args, 'project_codes');
  const purposeLabel = optionalPurposeLabel(args);
  const completionContract = completionContractInput(args, 'completion_contract');
  const sourceRefsAppend = optionalSourceRefsAppend(args);
  const executionMode = optionalEnum(args, 'execution_mode', TASK_EXECUTION_MODES);
  if (
    title === null && description === null && priority === null && assigneePersonId === null
    && waitingOnPersonId === undefined && dueAt === null && projectCodes === null && purposeLabel === null
    && completionContract === undefined && sourceRefsAppend === undefined && executionMode === null
  ) {
    throw new Error(
      'update_task requires at least one of: title, description, priority, assignee_person_id, waiting_on_person_id, due_at, project_codes, purpose_label, execution_mode, completion_contract, source_refs_append',
    );
  }
  return {
    path: `/api/companion/tasks/${encodeURIComponent(taskId)}`,
    method: 'PATCH',
    body: {
      expected_version: expectedVersion,
      ...(title !== null ? { title } : {}),
      ...(description !== null ? { description } : {}),
      ...(priority !== null ? { priority } : {}),
      ...(assigneePersonId !== null ? { assignee_person_id: assigneePersonId } : {}),
      ...(waitingOnPersonId !== undefined ? { waiting_on_person_id: waitingOnPersonId } : {}),
      ...(dueAt !== null ? { due_at: dueAt } : {}),
      ...(projectCodes !== null ? { project_codes: projectCodes } : {}),
      ...(purposeLabel !== null ? { purpose_label: purposeLabel } : {}),
      ...(completionContract !== undefined ? { completion_contract: completionContract } : {}),
      ...(executionMode !== null ? { execution_mode: executionMode } : {}),
      ...(sourceRefsAppend !== undefined ? { source_refs_append: sourceRefsAppend } : {}),
    },
  };
}

function transitionTaskRequest(args: Record<string, unknown>): TaskRequest {
  const taskId = requiredString(args, 'task_id');
  const expectedVersion = requiredVersion(args);
  const toStatus = optionalEnum(args, 'to_status', TASK_TRANSITION_STATUSES);
  if (!toStatus) throw new Error('to_status is required');
  const waitingOn = optionalString(args, 'waiting_on');
  const waitingOnPersonId = optionalString(args, 'waiting_on_person_id');
  const reviewAt = optionalString(args, 'review_at');
  return {
    path: `/api/companion/tasks/${encodeURIComponent(taskId)}/transitions`,
    method: 'POST',
    body: {
      expected_version: expectedVersion,
      to_status: toStatus,
      ...(waitingOn ? { waiting_on: waitingOn } : {}),
      ...(waitingOnPersonId ? { waiting_on_person_id: waitingOnPersonId } : {}),
      ...(reviewAt ? { review_at: reviewAt } : {}),
    },
  };
}

const LIST_MY_TASKS_KEYS = new Set(['statuses', 'limit', 'cursor']);
const CLAIM_NEXT_KEYS = new Set(['idempotency_key']);
const CLAIM_TASK_KEYS = new Set(['task_id', 'include_waiting', 'include_hold', 'idempotency_key']);
const RENEW_CLAIM_KEYS = new Set(['task_id', 'idempotency_key']);
const UPDATE_STATUS_KEYS = new Set(['task_id', 'expected_version', 'to_status', 'waiting_on', 'idempotency_key']);
const ATTACH_EVIDENCE_KEYS = new Set(['task_id', 'expected_version', 'kind', 'ref', 'idempotency_key']);
const RECORD_APPROVAL_KEYS = new Set(['task_id', 'id', 'decision', 'intent', 'what', 'conditions', 'source', 'idempotency_key']);
const QUEUE_UPDATE_STATUSES = new Set(['started', 'waiting_for_review', 'blocked', 'done']);
const EVIDENCE_KINDS = new Set(['pull_request', 'ci', 'production_readback']);
const APPROVAL_DECISIONS = new Set(['approved', 'scoped']);

function listMyTasksRequest(args: Record<string, unknown>): TaskRequest {
  assertAllowedKeys(args, LIST_MY_TASKS_KEYS, 'list_my_tasks');
  const query = new URLSearchParams();
  const statuses = optionalStringList(args, 'statuses');
  if (statuses) {
    if (statuses.some((status) => !TASK_TRANSITION_STATUSES.has(status))) {
      throw new Error('statuses contains an unsupported value');
    }
    query.set('statuses', statuses.join(','));
  }
  if (args.limit !== undefined && args.limit !== null) {
    if (typeof args.limit !== 'number' || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 50) {
      throw new Error('limit must be an integer from 1 to 50');
    }
    query.set('limit', String(args.limit));
  }
  const cursor = optionalString(args, 'cursor');
  if (cursor !== null) query.set('cursor', cursor);
  const suffix = query.toString();
  return {
    path: `/api/companion/agent-mcp/queue/tasks${suffix ? `?${suffix}` : ''}`,
    method: 'GET',
  };
}

function claimNextRequest(args: Record<string, unknown>, operationId: string): TaskRequest {
  assertAllowedKeys(args, CLAIM_NEXT_KEYS, 'claim_next');
  if (!operationId.trim()) throw new Error('operation_id is required');
  return {
    path: '/api/companion/agent-mcp/queue/claims',
    method: 'POST',
    body: { operation_id: operationId },
  };
}

function claimTaskRequest(args: Record<string, unknown>, operationId: string): TaskRequest {
  assertAllowedKeys(args, CLAIM_TASK_KEYS, 'claim_task');
  const taskId = requiredString(args, 'task_id');
  if (!operationId.trim()) throw new Error('operation_id is required');
  for (const key of ['include_waiting', 'include_hold']) {
    if (args[key] !== undefined && typeof args[key] !== 'boolean') {
      throw new Error(`${key} must be a boolean`);
    }
  }
  return {
    path: `/api/companion/agent-mcp/queue/tasks/${encodeURIComponent(taskId)}/claims`,
    method: 'POST',
    body: {
      operation_id: operationId,
      ...(args.include_waiting !== undefined ? { include_waiting: args.include_waiting } : {}),
      ...(args.include_hold !== undefined ? { include_hold: args.include_hold } : {}),
    },
  };
}

function renewClaimRequest(args: Record<string, unknown>): TaskRequest {
  assertAllowedKeys(args, RENEW_CLAIM_KEYS, 'renew_claim');
  const taskId = requiredString(args, 'task_id');
  return {
    path: `/api/companion/agent-mcp/queue/tasks/${encodeURIComponent(taskId)}/renewals`,
    method: 'POST',
    body: {},
  };
}

function updateStatusRequest(args: Record<string, unknown>): TaskRequest {
  assertAllowedKeys(args, UPDATE_STATUS_KEYS, 'update_status');
  const taskId = requiredString(args, 'task_id');
  const expectedVersion = requiredVersion(args);
  const toStatus = optionalEnum(args, 'to_status', QUEUE_UPDATE_STATUSES);
  if (!toStatus) throw new Error('to_status is required');
  const waitingOn = optionalString(args, 'waiting_on');
  if (toStatus === 'blocked' && waitingOn === null) {
    throw new Error('waiting_on is required when to_status is blocked');
  }
  if (toStatus !== 'blocked' && waitingOn !== null) {
    throw new Error('waiting_on is only allowed when to_status is blocked');
  }
  return {
    path: `/api/companion/agent-mcp/queue/tasks/${encodeURIComponent(taskId)}/status`,
    method: 'POST',
    body: {
      expected_version: expectedVersion,
      to_status: toStatus,
      ...(waitingOn !== null ? { waiting_on: waitingOn } : {}),
    },
  };
}

function attachEvidenceRequest(args: Record<string, unknown>): TaskRequest {
  assertAllowedKeys(args, ATTACH_EVIDENCE_KEYS, 'attach_evidence');
  const taskId = requiredString(args, 'task_id');
  const expectedVersion = requiredVersion(args);
  const kind = optionalEnum(args, 'kind', EVIDENCE_KINDS);
  if (!kind) throw new Error('kind is required');
  if (!isPlainObject(args.ref)) throw new Error('ref must be a plain object');
  return {
    path: `/api/companion/agent-mcp/queue/tasks/${encodeURIComponent(taskId)}/evidence`,
    method: 'POST',
    body: {
      expected_version: expectedVersion,
      kind,
      ref: args.ref,
    },
  };
}

function recordApprovalRequest(args: Record<string, unknown>): TaskRequest {
  assertAllowedKeys(args, RECORD_APPROVAL_KEYS, 'record_approval');
  const taskId = requiredString(args, 'task_id');
  const id = requiredString(args, 'id');
  if (!/^gate:\S+$/u.test(id)) throw new Error('id must match gate:<name>');
  const decision = optionalEnum(args, 'decision', APPROVAL_DECISIONS);
  if (!decision) throw new Error('decision is required');
  const source = requiredString(args, 'source');
  if (!source.startsWith('chat:')) throw new Error('source must start with "chat:"');
  const intent = optionalString(args, 'intent');
  const what = optionalString(args, 'what');
  const conditions = optionalString(args, 'conditions');
  return {
    path: `/api/companion/tasks/${encodeURIComponent(taskId)}/human-approvals`,
    method: 'POST',
    body: {
      id,
      decision,
      ...(intent !== null ? { intent } : {}),
      ...(what !== null ? { what } : {}),
      ...(conditions !== null ? { conditions } : {}),
      source,
    },
  };
}

function taskError(
  status: 'error' | 'unavailable',
  code: string,
  message: string,
  extra?: { http_status?: number; details?: unknown },
): TaskToolResult {
  return { status, error: { code, message, ...extra } };
}

async function readTaskToken(
  getToken: (() => Promise<string | null | undefined>) | undefined,
  label: string,
): Promise<{ token: string | null; error?: TaskToolResult }> {
  if (typeof getToken !== 'function') return { token: null };
  try {
    return { token: ((await getToken()) ?? '').trim() || null };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { token: null, error: taskError('unavailable', 'task_auth_unavailable', `${label} is unavailable: ${detail}`) };
  }
}

async function handleAgentQueueToolCall(
  name: string,
  args: Record<string, unknown>,
  dependencies: TaskToolDependencies,
): Promise<TaskToolResult> {
  const tokenResult = await readTaskToken(dependencies.getAgentTaskToken, 'Agent queue token');
  if (tokenResult.error) return tokenResult.error;
  const agentToken = tokenResult.token;
  if (!agentToken) return taskError('unavailable', 'task_auth_unavailable', 'Agent queue token is unavailable');

  const readOnly = name === 'list_my_tasks';
  let request: TaskRequest;
  let key: string | null = null;
  try {
    if (!readOnly) key = idempotencyKey(args, dependencies);
    if (name === 'list_my_tasks') request = listMyTasksRequest(args);
    else if (name === 'claim_next') request = claimNextRequest(args, key ?? '');
    else if (name === 'claim_task') request = claimTaskRequest(args, key ?? '');
    else if (name === 'renew_claim') request = renewClaimRequest(args);
    else if (name === 'update_status') request = updateStatusRequest(args);
    else request = attachEvidenceRequest(args);
  } catch (error) {
    return taskError('error', 'task_input_invalid', error instanceof Error ? error.message : String(error));
  }

  const url = `${dependencies.apiUrl.replace(/\/+$/, '')}${request.path}`;
  let response: Response;
  try {
    response = await (dependencies.fetch || globalThis.fetch)(url, {
      method: request.method,
      headers: {
        Authorization: `Bearer ${agentToken}`,
        ...(request.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(key !== null ? { 'Idempotency-Key': key } : {}),
      },
      ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
      redirect: 'manual',
    });
  } catch (error) {
    return taskError('unavailable', 'task_api_unavailable', error instanceof Error ? error.message : String(error));
  }

  const redirect = (response.status >= 300 && response.status <= 399)
    || response.type === 'opaqueredirect'
    || response.status === 0;
  if (redirect) {
    return taskError('error', 'task_api_error', `Agent queue request was redirected (${response.status})`, { http_status: response.status });
  }

  let payload: unknown = null;
  const text = await response.text();
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }

  const decodedBody = payload;
  const body = isPlainObject(decodedBody) ? decodedBody : {};
  const message = typeof body.message === 'string'
    ? body.message
    : `${response.status} ${response.statusText}`.trim();

  if (response.status >= 500) {
    return taskError('unavailable', 'task_api_unavailable', message, {
      http_status: response.status,
      details: { server_code: body.code ?? null, body: decodedBody },
    });
  }
  if (!response.ok) {
    const serverCode = typeof body.code === 'string'
      ? body.code
      : typeof body.error === 'string' ? body.error : 'task_api_error';
    return taskError('error', serverCode, message, { http_status: response.status, details: decodedBody });
  }
  if (!isPlainObject(payload)) {
    return taskError('error', 'task_contract_error', 'Expected an agent queue object response');
  }
  return { status: 'ok', queue: payload };
}
export async function handleTaskToolCall(
  name: string,
  args: Record<string, unknown>,
  dependencies: TaskToolDependencies,
): Promise<TaskToolResult | null> {
  const isHumanDelegationTool = HUMAN_TASK_DELEGATION_TOOL_NAMES.has(name);
  if (!TASK_TOOL_NAMES.has(name) && !isHumanDelegationTool) {
    return null;
  }
  if (AGENT_QUEUE_TOOL_NAMES.has(name)) {
    return await handleAgentQueueToolCall(name, args, dependencies);
  }
  if (name === 'record_approval' && typeof dependencies.getAgentTaskToken === 'function') {
    const agentCheck = await readTaskToken(dependencies.getAgentTaskToken, 'Agent Task boundary token');
    if (agentCheck.token) return taskError('error', 'agent_tool_denied', 'record_approval requires a CEO person session');
  }
  const actAsPerson = typeof dependencies.getPersonToken === 'function';
  if (isHumanDelegationTool && !actAsPerson) {
    return taskError('unavailable', 'task_auth_unavailable', 'Human Task delegation requires a person connection session');
  }
  let token: string | undefined;
  if (actAsPerson) {
    const personResult = await readTaskToken(dependencies.getPersonToken, 'Connection session token');
    if (personResult.error) return personResult.error;
    if (!personResult.token) return taskError('unavailable', 'task_auth_unavailable', 'Connection session token is unavailable');
    token = personResult.token;
  } else {
    token = dependencies.token?.trim();
    if (!token) {
      return taskError('unavailable', 'task_store_not_configured', 'Canonical Task API token is not configured (BRAINBASE_TASK_API_TOKEN)');
    }
  }
  let agentTaskToken: string | null = null;
  if (name === 'create_task' || name === 'get_task') {
    const agentResult = await readTaskToken(dependencies.getAgentTaskToken, 'Agent Task boundary token');
    if (agentResult.error) return agentResult.error;
    agentTaskToken = agentResult.token;
  }
  const agentCreate = name === 'create_task' && Boolean(agentTaskToken);
  const readOnly = TASK_READ_TOOL_NAMES.has(name) || HUMAN_TASK_DELEGATION_READ_TOOL_NAMES.has(name);
  let request: TaskRequest;
  let key: string | null = null;
  let outcomeIdentity: { taskId: string; projectCode: string } | null = null;
  let delegationIdentity: { taskId: string; projectCode: string } | null = null;
  let missingFields: string[] = [];
  let unusedFields: string[] = [];
  try {
    if (!readOnly) key = idempotencyKey(args, dependencies);
    if (name === 'get_task') request = agentTaskToken
      ? { path: `/api/companion/agent-mcp/tasks/${encodeURIComponent(requiredString(args, 'task_id'))}`, method: 'GET' }
      : getTaskRequest(args);
    else if (name === 'get_task_outcome') {
      outcomeIdentity = {
        taskId: requiredString(args, 'task_id'),
        projectCode: requiredString(args, 'project_code'),
      };
      request = getTaskOutcomeRequest(args);
    }
    else if (name === 'create_task_delegation') {
      delegationIdentity = {
        taskId: requiredString(args, 'task_id'),
        projectCode: requiredString(args, 'project_code'),
      };
      request = createTaskDelegationRequest(args);
    }
    else if (name === 'read_task_delegation') {
      delegationIdentity = {
        taskId: requiredString(args, 'task_id'),
        projectCode: requiredString(args, 'project_code'),
      };
      request = readTaskDelegationRequest(args);
    }
    else if (name === 'list_tasks') request = listTasksRequest(args);
    else if (name === 'create_task') {
      request = agentCreate ? createAgentTaskRequest(args, key ?? '') : createTaskRequest(args);
      missingFields = createMissingFields(args);
      if (!agentCreate) unusedFields = collectUnusedFields(args, CREATE_TASK_KEYS);
    }
    else if (name === 'update_task') {
      request = updateTaskRequest(args);
      unusedFields = collectUnusedFields(args, UPDATE_TASK_KEYS);
    }
    else if (name === 'transition_task') request = transitionTaskRequest(args);
    else if (name === 'record_approval') request = recordApprovalRequest(args);
    else request = deleteTaskRequest(args);
  } catch (error) {
    return {
      status: 'error',
      error: {
        code: 'task_input_invalid',
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
  const url = `${dependencies.apiUrl.replace(/\/+$/, '')}${request.path}`;
  const authorizationToken = agentTaskToken || token;
  let response: Response;
  try {
    response = await (dependencies.fetch || globalThis.fetch)(url, {
      method: request.method,
      headers: {
        Authorization: `Bearer ${authorizationToken}`,
        ...(request.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(key !== null ? { 'Idempotency-Key': key } : {}),
      },
      ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
      ...(agentTaskToken ? { redirect: 'manual' as const } : {}),
    });
  } catch (error) {
    return {
      status: 'unavailable',
      error: {
        code: 'task_api_unavailable',
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
  let payload: unknown = null;
  const text = await response.text();
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const body = payload as { code?: string; message?: string; error?: string } | null;
    const unavailable = response.status >= 500;
    return {
      status: unavailable ? 'unavailable' : 'error',
      error: {
        code: body?.code || body?.error || (unavailable ? 'task_api_unavailable' : 'task_api_error'),
        message: body?.message || `${response.status} ${response.statusText}`.trim(),
        http_status: response.status,
        ...(payload !== null ? { details: payload } : {}),
      },
    };
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      status: 'error',
      error: {
        code: 'task_contract_error',
        message: 'Expected a Canonical Task object response',
      },
    };
  }

  const body = payload as Record<string, unknown>;
  if (agentCreate) {
    const task = body.task;
    if (!isPlainObject(task) || typeof task.id !== 'string' || !task.id.trim()) {
      return {
        status: 'error',
        error: {
          code: 'task_contract_error',
          message: 'Expected the agent Task boundary readback',
          details: body,
        },
      };
    }
    return {
      status: 'ok',
      task,
      ...(isPlainObject(body.actor) ? { actor: body.actor } : {}),
      ...(typeof body.operation_id === 'string' ? { operation_id: body.operation_id } : {}),
      ...(missingFields.length ? { missing_fields: missingFields } : {}),
    };
  }
  if (name === 'list_tasks') return readListTasksResponse(body);
  if (name === 'get_task_outcome') {
    if (
      !outcomeIdentity
      || body.task_id !== outcomeIdentity.taskId
      || body.project_code !== outcomeIdentity.projectCode
    ) {
      return {
        status: 'error',
        error: {
          code: 'task_contract_error',
          message: 'Canonical Task outcome response identity does not match the requested Task and project',
          details: body,
        },
      };
    }
    return { status: 'ok', outcome: body };
  }
  if (name === 'create_task_delegation') {
    const delegation = body.delegation;
    if (
      body.readback_status !== 'persisted'
      || body.task_completion !== 'unchanged'
      || !Number.isSafeInteger(body.task_version) || Number(body.task_version) < 1
      || typeof body.replayed !== 'boolean'
      || !delegationIdentity
      || !isPlainObject(delegation)
      || delegation.task_id !== delegationIdentity.taskId
      || delegation.project_code !== delegationIdentity.projectCode
    ) {
      return {
        status: 'error',
        error: {
          code: 'task_contract_error',
          message: 'Human Task delegation response is not a persisted readback for the requested Task and project',
          details: body,
        },
      };
    }
    return { status: 'ok', delegation: body };
  }
  if (name === 'read_task_delegation') {
    const delegation = body.delegation;
    const delegationIdentityMatches = delegation === null
      || (isPlainObject(delegation)
        && delegation.task_id === delegationIdentity?.taskId
        && delegation.project_code === delegationIdentity?.projectCode);
    if (
      body.readback_status !== 'complete'
      || body.task_completion !== 'unchanged'
      || !Number.isSafeInteger(body.task_version) || Number(body.task_version) < 1
      || !delegationIdentity
      || body.task_id !== delegationIdentity.taskId
      || body.project_code !== delegationIdentity.projectCode
      || !Object.hasOwn(body, 'delegation')
      || !delegationIdentityMatches
    ) {
      return {
        status: 'error',
        error: {
          code: 'task_contract_error',
          message: 'Human Task delegation response identity does not match the requested Task and project',
          details: body,
        },
      };
    }
    return { status: 'ok', delegation: body };
  }
  if (name === 'record_approval') {
    return { status: 'ok', approval: body };
  }
  if (name === 'delete_task') {
    if (body.deleted !== true || typeof body.task_id !== 'string') {
      return { status: 'error', error: { code: 'task_contract_error', message: 'Expected a Canonical Task delete receipt' } };
    }
    return { status: 'ok', task: { id: body.task_id, ...body } };
  }
  return {
    status: 'ok',
    task: body,
    ...(missingFields.length ? { missing_fields: missingFields } : {}),
    ...(unusedFields.length ? { unused_fields: unusedFields } : {}),
  };
}

export const mcpOAuthRegistrationTools: Tool[] = [
  { name: 'brainbase_registration_whoami', description: 'この接続の登録の申請と、その状態を返します。expiresAt は接続（grant）の期限です。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'brainbase_registration_status', description: '登録の申請の状態（承認待ち・取り下げ済みなど）を返します。expiresAt は接続（grant）の期限です。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
];

export async function callMcpOAuthRegistrationTool(name: string, delegationToken: string, apiUrl: string): Promise<unknown> {
  const operation = name === 'brainbase_registration_status' ? 'status'
    : name === 'brainbase_registration_whoami' ? 'whoami' : null;
  if (!operation || !delegationToken.trim()) throw new Error('registration_tool_denied');
  const url = new URL('/api/auth/mcp/registration', apiUrl);
  const response = await fetch(url, {
    method: 'GET', headers: { Authorization: `Bearer ${delegationToken}`, Accept: 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`registration_api_error: ${response.status}`);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error('registration_api_error: invalid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('registration_api_error: invalid registration response');
  }
  const registration = body as Record<string, unknown>;
  const nullableTextFields = [
    'organizationId', 'memberId', 'personId', 'ownerPersonId', 'subject',
    'requestId', 'workspaceConnectionId', 'externalSubjectId',
  ];
  if (registration.status !== 'grant_issued'
    || !['agent', 'person'].includes(registration.principalKind as string)
    || typeof registration.registrationStatus !== 'string' || !registration.registrationStatus.trim()
    || !nullableTextFields.every(key => registration[key] === null || typeof registration[key] === 'string')
    || !(registration.scopes === null || (Array.isArray(registration.scopes)
      && registration.scopes.every(scope => typeof scope === 'string')))
    || !(registration.expiresAt === null || (typeof registration.expiresAt === 'string'
      && Number.isFinite(Date.parse(registration.expiresAt))))) {
    throw new Error('registration_api_error: invalid registration response');
  }
  // Match the organization-auth registration response; never forward extra grant secrets.
  const responseFields = [
    'status', 'principalKind', ...nullableTextFields, 'scopes', 'expiresAt', 'registrationStatus',
  ];
  return Object.fromEntries(responseFields.map(key => [key, registration[key]]));
}
