import { createHash } from 'node:crypto';
import {
  canTransitionCanonicalTaskStatus,
  hasInvalidCanonicalTaskProjectCode,
  isCanonicalTaskPriority,
  isCanonicalTaskStatus,
  normalizeCanonicalTaskProjectCodes,
  type CanonicalTaskPriority,
  type CanonicalTaskStatus,
} from './canonical-task-contract.js'; import { normalizeExecutionModeForCreate, normalizeExecutionModeForUpdate, normalizeStoredExecutionMode, omitDefaultExecutionModeForFingerprint, type ExecutionMode } from './canonical-task-execution-mode.js';
import {
  normalizeCanonicalTaskPrincipal,
  principalNamespace,
  type CanonicalTaskPrincipal,
} from './canonical-task-principal.js';

type JsonRecord = Record<string, unknown>;

type CanonicalTaskDeleteResult = {
  task_id: string;
  deleted: true;
  version: number;
};

/**
 * The operation coordinator persists this private field with a prepared
 * delete result so a completed replay can rebuild its audit envelope after
 * the task row has been removed. It is stripped before the public response.
 */
type CanonicalTaskDeleteOperationResult = CanonicalTaskDeleteResult & {
  _audit_source_refs?: unknown[];
  _storage_scope?: string;
};

export type CanonicalTaskAction =
  | 'list'
  | 'search'
  | 'read'
  | 'create'
  | 'update'
  | 'transition'
  | 'delete';

export type CanonicalTaskAuditAction =
  | 'canonical_task.created'
  | 'canonical_task.updated'
  | 'canonical_task.transitioned'
  | 'canonical_task.deleted';

export interface CanonicalTaskContext extends JsonRecord {
  principal: CanonicalTaskPrincipal;
  authSource?: string | null;
  auditPrincipal?: CanonicalTaskPrincipal | null;
  auditAuthSource?: string | null;
  idempotencyKey?: string | null;
  /** Opaque host-policy scope, not authority or task input. */
  storageScope?: string;
}

/** Conditions to review; this metadata is not evidence of completion. */
export interface CanonicalTaskCompletionContract {
  goal: string;
  criteria: Array<{ id: string; condition: string }>;
}

export type CanonicalTaskRecordKind = 'work' | 'request' | 'requirement';

export function isCanonicalTaskRecordKind(value: unknown): value is CanonicalTaskRecordKind {
  return value === 'work' || value === 'request' || value === 'requirement';
}

export interface CanonicalTaskRecord extends JsonRecord {
  id: string;
  /** Optional for older repository implementations; public responses always include it. */
  record_kind?: CanonicalTaskRecordKind | 'unknown'; execution_mode?: ExecutionMode;
  ledger_attributes?: JsonRecord | null;
  /** NULL is unrecorded and must not be interpreted as false. */
  ledger_agreed?: boolean | null;
  version: number;
  title: string;
  description?: string | null;
  status: CanonicalTaskStatus;
  priority: CanonicalTaskPriority;
  assignee_person_id?: string | null;
  assignee_display_name?: string | null;
  /** When work is planned to begin; null when unplanned. Never later than due_at. */
  start_at?: string | null;
  due_at?: string | null;
  waiting_on?: string | null;
  /** The Graph person a waiting task waits on; null when it waits on a condition or nobody in particular. */
  waiting_on_person_id?: string | null;
  review_at?: string | null;
  completed_at?: string | null;
  source_refs?: unknown[];
  project_codes?: string[];
  /** What the work is for, in a few words (one per task); null when unlabelled. */
  purpose_label?: string | null;
  completion_contract?: CanonicalTaskCompletionContract | null;
  created_at?: string | null;
  updated_at?: string | null;
  web_url?: string | null;
}

export interface CanonicalTaskCreateInput extends JsonRecord {
  record_kind?: CanonicalTaskRecordKind; execution_mode?: ExecutionMode;
  /** Host policy validates kind-specific keys and authority to set agreement. */
  ledger_attributes?: JsonRecord | null;
  ledger_agreed?: boolean | null;
  completion_contract?: unknown;
  title: string;
  description?: string | null;
  priority?: CanonicalTaskPriority | string | null;
  assignee_person_id?: string | null;
  /** When work is planned to begin; null when unplanned. Never later than due_at. */
  start_at?: string | null;
  due_at?: string | null;
  waiting_on?: string | null;
  waiting_on_person_id?: string | null;
  review_at?: string | null;
  source_refs?: unknown[];
  project_codes?: unknown;
  purpose_label?: string | null;
}

export interface CanonicalTaskUpdateInput extends JsonRecord { execution_mode?: ExecutionMode;
  completion_contract?: unknown;
  title?: string;
  description?: string | null;
  priority?: CanonicalTaskPriority | string | null;
  assignee_person_id?: string | null;
  /** When work is planned to begin; null when unplanned. Never later than due_at. */
  start_at?: string | null;
  due_at?: string | null;
  waiting_on?: string | null;
  waiting_on_person_id?: string | null;
  review_at?: string | null;
  source_refs?: unknown[];
  source_refs_append?: unknown[];
  project_codes?: unknown;
  purpose_label?: string | null;
}

export interface CanonicalTaskListFilters extends JsonRecord {
  statuses?: unknown;
  status?: unknown;
  priorities?: unknown;
  priority?: unknown;
  projectCodes?: unknown;
  projectCode?: unknown;
  project_code?: unknown;
  assigneePersonId?: string | null;
  dueAfter?: string | null;
  dueBefore?: string | null;
  limit?: number | string | null;
  cursor?: string | null;
}

export interface CanonicalTaskSearchFilters extends CanonicalTaskListFilters {
  q?: string | null;
  query?: string | null;
}

export interface CanonicalTaskPage {
  items: CanonicalTaskRecord[];
  totalCount?: number | null;
  countStatus?: string | null;
  nextCursor?: string | null;
  readStatus?: string | null;
  total_count?: number | null;
  count_status?: string | null;
  next_cursor?: string | null;
  read_status?: string | null;
  has_more?: boolean;
  as_of?: string;
  warnings?: string[];
  [key: string]: unknown;
}

export interface CanonicalTaskSearchPage extends CanonicalTaskPage {
  query: string;
}

export interface CanonicalTaskAuditEntry extends JsonRecord {
  id: string;
  actor: CanonicalTaskPrincipal;
  actor_id: string;
  actor_type: CanonicalTaskPrincipal['type'];
  actor_principal: CanonicalTaskPrincipal;
  actor_namespace: string;
  auth_source: string | null;
  action: CanonicalTaskAuditAction;
  target_type: 'canonical_task';
  target_id: string;
  changes: JsonRecord;
  source_refs: unknown[];
}

export interface CanonicalTaskTransactionClient {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

export interface CanonicalTaskRepository {
  /** Durable PostgreSQL repositories require a release readiness binding. */
  requiresReadiness?: boolean;
  assertAvailable?(): Promise<void>;
  list(filters: CanonicalTaskListFilters, storageScope?: string): Promise<CanonicalTaskPage>;
  search(filters: CanonicalTaskSearchFilters, storageScope?: string): Promise<CanonicalTaskPage>;
  get(taskId: string, storageScope?: string): Promise<CanonicalTaskRecord | null>;
  findByIdempotencyKey(key: string, storageScope?: string): Promise<CanonicalTaskRecord | null>;
  create(input: JsonRecord, storageScope?: string): Promise<CanonicalTaskRecord>;
  /**
   * Create a Task and run the audit writer inside one database transaction.
   * A throwing writer must roll back the Task insert.
   */
  createWithAudit?(
    input: JsonRecord,
    runAudit: (created: CanonicalTaskRecord, client: CanonicalTaskTransactionClient) => Promise<void>,
    storageScope?: string,
  ): Promise<CanonicalTaskRecord>;
  update(taskId: string, patch: JsonRecord, storageScope?: string): Promise<CanonicalTaskRecord>;
  delete(taskId: string, expectedVersion: number, storageScope?: string): Promise<void>;
}

export interface CanonicalTaskAuditRepository {
  /** Declare support before offering the same-transaction audit contract. */
  supportsTransactionClient?: boolean;
  upsertAuditLog(
    entry: CanonicalTaskAuditEntry,
    options?: { client?: CanonicalTaskTransactionClient },
  ): Promise<void>;
}

export interface CanonicalTaskAuthorizationRequest {
  action: CanonicalTaskAction;
  context: CanonicalTaskContext;
  task?: CanonicalTaskRecord | null;
  input?: unknown;
}

export interface CanonicalTaskPolicy {
  normalizeContext?(context: CanonicalTaskContext): CanonicalTaskContext | Promise<CanonicalTaskContext>;
  authorize(request: CanonicalTaskAuthorizationRequest): void | Promise<void>;
  scopeFilters?(input: {
    operation: 'list' | 'search';
    context: CanonicalTaskContext;
    filters: CanonicalTaskListFilters | CanonicalTaskSearchFilters;
  }):
    | Partial<CanonicalTaskListFilters | CanonicalTaskSearchFilters>
    | void
    | Promise<Partial<CanonicalTaskListFilters | CanonicalTaskSearchFilters> | void>;
}

export type CanonicalTaskClock = () => Date;
export type CanonicalTaskBaseUrl = string | (() => string | null | undefined);

export interface CanonicalTaskOperationRequest<T> {
  scope: string;
  operationKey: string;
  fingerprint: string;
  /**
   * Persist only the stable reference needed to resume an operation. The
   * coordinator must not need to serialize the complete Task payload.
   */
  projectResult?: (result: T) => unknown;
  /**
   * Inspect durable state after a caller or coordinator restart. A recovery
   * result is deliberately explicit so a missing record is not mistaken for
   * a successful replay.
   */
  recover?: () => Promise<CanonicalTaskOperationRecovery<T>>;
  run: () => Promise<T>;
}

export interface CanonicalTaskOperationRecovery<T> {
  recovered: boolean;
  result?: T;
}

export interface CanonicalTaskPreparedDeleteRequest<T> {
  scope?: string;
  operationKey: string;
  fingerprint: string;
  /** Fingerprint for the task-version claim paired with the delete intent. */
  versionFingerprint: string;
  versionClaimKey: string;
  principalNamespace: string;
  storageScope?: string;
  prepare: () => Promise<{
    result: T;
    task?: CanonicalTaskRecord | null;
    authorizationSnapshot?: JsonRecord;
  }>;
  findTask: () => Promise<CanonicalTaskRecord | null>;
  removeTask: (task?: CanonicalTaskRecord) => Promise<void>;
  /** Reauthorize a completed or already-applied delete from its durable snapshot. */
  authorizeReplay?: (authorizationSnapshot: JsonRecord, result: T) => Promise<void>;
  projectResult?: (result: T) => unknown;
  recover?: () => Promise<CanonicalTaskOperationRecovery<T>>;
}

export interface CanonicalTaskMutationReadiness {
  /** Reject the mutation unless the persisted release readiness still matches. */
  assertMutationReady(): Promise<void>;
}

export interface CanonicalTaskOperationRepository {
  /** Durable PostgreSQL coordinators set this marker and require readiness binding. */
  requiresReadiness?: boolean;
  execute<T>(request: CanonicalTaskOperationRequest<T>): Promise<T>;
  executePreparedDelete?<T>(request: CanonicalTaskPreparedDeleteRequest<T>): Promise<T>;
}

export interface CanonicalTaskServiceOptions {
  repository: CanonicalTaskRepository;
  auditRepository?: CanonicalTaskAuditRepository;
  policy?: CanonicalTaskPolicy;
  operationRepository?: CanonicalTaskOperationRepository;
  readiness?: CanonicalTaskMutationReadiness | null;
  clock?: CanonicalTaskClock;
  baseUrl?: CanonicalTaskBaseUrl;
}

export class CanonicalTaskError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: JsonRecord;
  readonly fieldErrors: Record<string, string[]>;
  readonly currentTask?: CanonicalTaskRecord;

  constructor(
    code: string,
    message: string,
    status = 400,
    details: JsonRecord = {},
    options: { fieldErrors?: Record<string, string[]>; currentTask?: CanonicalTaskRecord } = {},
  ) {
    super(message);
    this.name = 'CanonicalTaskError';
    this.code = code;
    this.status = status;
    this.details = details;
    this.fieldErrors = options.fieldErrors
      ?? (details.fieldErrors as Record<string, string[]> | undefined)
      ?? {};
    this.currentTask = options.currentTask
      ?? (details.currentTask as CanonicalTaskRecord | undefined);
  }
}

const MAX_TITLE_LENGTH = 200;
const MAX_SEARCH_LENGTH = 200;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_JSON_DEPTH = 128;
const MAX_LEDGER_ATTRIBUTES_JSON_BYTES = 64 * 1024;
const RESERVED_IDEMPOTENCY_PREFIXES = ['api:', 'workflow:'];
const CREATE_FIELDS = new Set([
  'record_kind', 'execution_mode',
  'ledger_attributes',
  'ledger_agreed',
  'completion_contract',
  'title',
  'description',
  'priority',
  'assignee_person_id',
  'start_at',
  'due_at',
  'waiting_on',
  'waiting_on_person_id',
  'review_at',
  'source_refs',
  'project_codes',
  'purpose_label',
]);
const MUTABLE_FIELDS = new Set([
  'completion_contract', 'execution_mode',
  'expected_version',
  'title',
  'description',
  'priority',
  'assignee_person_id',
  'start_at',
  'due_at',
  'waiting_on',
  'waiting_on_person_id',
  'review_at',
  'source_refs',
  'source_refs_append',
  'project_codes',
  'purpose_label',
]);

function fail(code: string, message: string, status = 400, details: JsonRecord = {}): never {
  throw new CanonicalTaskError(code, message, status, details);
}

function failValidation(fieldErrors: Record<string, string[]>): never {
  throw new CanonicalTaskError(
    'validation_failed',
    'Canonical Task request is invalid',
    422,
    { fieldErrors },
    { fieldErrors },
  );
}

function normalizeString(
  value: unknown,
  field: string,
  options: { required?: boolean; max?: number; multiline?: boolean } = {},
): string | null {
  const text = value == null ? '' : String(value).normalize('NFKC');
  // Multi-line fields keep line breaks and tabs; CRLF/CR are stored as LF.
  const normalized = (options.multiline ? text.replace(/\r\n?/gu, '\n') : text).trim();
  if (!normalized) {
    if (options.required) fail('validation_error', `${field} is required`, 400, { field });
    return null;
  }
  const controlCharacters = options.multiline ? /[\u0000-\u0008\u000b-\u001f\u007f]/u : /[\u0000-\u001f\u007f]/u;
  if (controlCharacters.test(normalized)) {
    fail('validation_error', `${field} contains control characters`, 400, { field });
  }
  if (options.max && normalized.length > options.max) {
    fail('validation_error', `${field} exceeds the maximum length`, 400, { field, max: options.max });
  }
  return normalized;
}

/** A Graph person ID, as for the assignee; empty or null means no person. */
function normalizeWaitingOnPersonId(value: unknown): string | null {
  return normalizeString(value, 'waiting_on_person_id', { max: 200 });
}

/** A purpose label: a single line of at most 30 characters; empty or null clears it. */
const MAX_PURPOSE_LABEL_LENGTH = 30;
function normalizePurposeLabel(value: unknown): string | null {
  return normalizeString(value, 'purpose_label', { max: MAX_PURPOSE_LABEL_LENGTH });
}

function normalizeCompletionContract(value: unknown): CanonicalTaskCompletionContract | null {
  if (value == null) return null;
  const object = (candidate: unknown, keys: string[]): JsonRecord => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(candidate))
      || Object.keys(candidate).some((key) => !keys.includes(key))) {
      fail('validation_error', 'completion_contract contains an invalid object');
    }
    return candidate as JsonRecord;
  };
  const text = (candidate: unknown, field: string): string => {
    if (typeof candidate !== 'string') fail('validation_error', `${field} must be a string`);
    return normalizeString(candidate, field, { required: true, max: 2000, multiline: true }) as string;
  };
  const contract = object(value, ['goal', 'criteria']);
  const goal = text(contract.goal, 'completion_contract.goal');
  if (!Array.isArray(contract.criteria) || contract.criteria.length < 1 || contract.criteria.length > 50) {
    fail('validation_error', 'completion_contract.criteria must contain 1 to 50 conditions');
  }
  const ids = new Set<string>();
  const criteria = Array.from(contract.criteria, (candidate) => {
    const criterion = object(candidate, ['id', 'condition']);
    if (typeof criterion.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(criterion.id)
      || ids.has(criterion.id)) {
      fail('validation_error', 'completion_contract criterion id is invalid or duplicated');
    }
    ids.add(criterion.id);
    return { id: criterion.id, condition: text(criterion.condition, 'completion_contract.criteria.condition') };
  });
  return { goal, criteria };
}

function assertStartNotAfterDue(startAt: string | null, dueAt: string | null): void {
  if (startAt && dueAt && Date.parse(startAt) > Date.parse(dueAt)) {
    fail('validation_error', 'start_at must not be later than due_at', 400, { fields: ['start_at', 'due_at'] });
  }
}

function normalizeIsoDate(value: unknown, field: string): string | null {
  const text = normalizeString(value, field);
  if (text == null) return null;
  if (field === 'start_at') {
    const parts = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(text);
    if (!parts) fail('validation_error', `${field} must be an ISO date`, 400, { field });
    const year = Number(parts[1]);
    const month = Number(parts[2]);
    const day = Number(parts[3]);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12 || day < 1 || day > days[month - 1]) {
      fail('validation_error', `${field} must be a valid calendar date`, 400, { field });
    }
  }
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) fail('validation_error', `${field} must be an ISO date`, 400, { field });
  return date.toISOString();
}

function normalizeLimit(value: unknown, max = MAX_LIMIT): number {
  if (value == null || value === '') return DEFAULT_LIMIT;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    failValidation({ limit: [`must_be_between_1_and_${max}`] });
  }
  return limit;
}

// Optional list filters are only sent to the repository when they carry a value.
// An empty value must mean "no filter", never "match IS NULL".
function optionalFilter<K extends string>(key: K, value: string | null): Partial<Record<K, string>> {
  return value == null ? {} : ({ [key]: value } as Record<K, string>);
}

function normalizeCursor(value: unknown): string | null {
  return normalizeString(value, 'cursor', { max: 500 });
}

function normalizeCollection(value: unknown, field: string): string[] | undefined {
  if (value == null || value === '') return undefined;
  const values = Array.isArray(value) ? value : [value];
  const normalized = values.flatMap((item) => String(item).split(','))
    .map((item) => item.normalize('NFKC').trim())
    .filter(Boolean);
  if (normalized.length === 0) return undefined;
  if (normalized.some((item) => /[\u0000-\u001f\u007f]/u.test(item))) {
    fail('validation_error', `${field} contains control characters`, 400, { field });
  }
  return [...new Set(normalized)];
}

function normalizeProjectCodes(value: unknown): string[] | undefined {
  if (value == null || value === '') return undefined;
  if (hasInvalidCanonicalTaskProjectCode(value)) {
    failValidation({ project_codes: ['invalid_project_code'] });
  }
  return normalizeCanonicalTaskProjectCodes(value);
}

function normalizeSourceRefs(value: unknown): unknown[] | undefined {
  if (value == null) return undefined;
  if (!Array.isArray(value)) fail('validation_error', 'source_refs must be an array', 400, { field: 'source_refs' });
  return value;
}

function isPlainJsonObject(value: unknown): value is JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertJsonValue(value: unknown, field: string, ancestors = new Set<object>(), depth = 0): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return;
    fail('validation_error', `${field} must contain JSON-serializable values`, 400, { field });
  }
  if (typeof value !== 'object') {
    fail('validation_error', `${field} must contain JSON-serializable values`, 400, { field });
  }
  if (depth >= MAX_JSON_DEPTH) {
    fail('validation_error', `${field} exceeds the maximum JSON nesting depth`, 400, { field });
  }
  if (ancestors.has(value)) {
    fail('validation_error', `${field} must contain JSON-serializable values`, 400, { field });
  }
  ancestors.add(value);
  if (Array.isArray(value)) {
    for (const key of Reflect.ownKeys(value)) {
      if (key === 'length') continue;
      if (typeof key !== 'string' || !/^(?:0|[1-9]\d*)$/u.test(key)
        || Number(key) >= value.length
        || !Object.prototype.propertyIsEnumerable.call(value, key)) {
        fail('validation_error', `${field} must contain JSON-serializable values`, 400, { field });
      }
    }
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, index)) {
        fail('validation_error', `${field} must contain JSON-serializable values`, 400, { field });
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !('value' in descriptor)) {
        fail('validation_error', `${field} must contain JSON-serializable values`, 400, { field });
      }
      assertJsonValue(descriptor.value, `${field}[${index}]`, ancestors, depth + 1);
    }
  } else if (isPlainJsonObject(value)) {
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string' || !Object.prototype.propertyIsEnumerable.call(value, key)) {
        fail('validation_error', `${field} must contain JSON-serializable values`, 400, { field });
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor)) {
        fail('validation_error', `${field} must contain JSON-serializable values`, 400, { field });
      }
      assertJsonValue(descriptor.value, `${field}.${key}`, ancestors, depth + 1);
    }
  } else {
    fail('validation_error', `${field} must contain plain JSON objects`, 400, { field });
  }
  ancestors.delete(value);
}

function normalizeSourceRefsAppend(value: unknown): unknown[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    fail('validation_error', 'source_refs_append must be an array of plain JSON objects', 400, { field: 'source_refs_append' });
  }
  // Validate the array container itself so sparse, symbol-keyed, accessor, or
  // otherwise non-JSON properties cannot bypass the per-reference checks.
  assertJsonValue(value, 'source_refs_append');
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, index)) {
      fail('validation_error', 'source_refs_append must be an array of plain JSON objects', 400, { field: 'source_refs_append' });
    }
    const ref = value[index];
    const field = `source_refs_append[${index}]`;
    if (!isPlainJsonObject(ref)) {
      fail('validation_error', 'source_refs_append must be an array of plain JSON objects', 400, { field: 'source_refs_append' });
    }
    assertJsonValue(ref, field);
  }
  return value;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as JsonRecord)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalize(entry)]));
  }
  return value;
}

function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

/**
 * Appended source references use code-unit key ordering so the same JSON
 * object has one fingerprint across runtimes and locale settings. Keep the
 * existing canonicalizer above unchanged because its fingerprints are already
 * persisted for older create/update/transition operations.
 */
function canonicalizeSourceRefsAppend(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeSourceRefsAppend);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as JsonRecord)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => [key, canonicalizeSourceRefsAppend(entry)]));
  }
  return value;
}

function sourceRefsAppendFingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalizeSourceRefsAppend(value))).digest('hex');
}

function mergeSourceRefs(existing: unknown, additions: unknown[]): unknown[] {
  if (existing != null && !Array.isArray(existing)) {
    fail('validation_error', 'source_refs must be an array', 400, { field: 'source_refs' });
  }
  const existingRefs = Array.isArray(existing) ? existing : [];
  const merged = [...existingRefs];
  const known = new Set<string>();
  for (const ref of existingRefs) {
    try {
      known.add(sourceRefsAppendFingerprint(ref));
    } catch {
      // Preserve legacy references exactly, but do not block valid additions.
    }
  }
  for (const addition of additions) {
    const key = sourceRefsAppendFingerprint(addition);
    if (known.has(key)) continue;
    known.add(key);
    merged.push(addition);
  }
  return merged;
}

function validHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

function scopedNamespace(context: CanonicalTaskContext): string {
  return context.storageScope === undefined ? principalNamespace(context.principal)
    : `v2.${Buffer.from(JSON.stringify({ actor: context.principal, storageScope: context.storageScope })).toString('base64url')}`;
}
function operationKey(context: CanonicalTaskContext, clientKey: string, prefix: string): string {
  return `${prefix}${scopedNamespace(context)}:${clientKey}`;
}

function extractPersistedFingerprint(task: CanonicalTaskRecord): string | null {
  const value = task.payload_fingerprint ?? task._payload_fingerprint;
  return typeof value === 'string' ? value : null;
}

function projectTaskResult(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  const candidate = result as JsonRecord;
  if (typeof candidate.id === 'string' && Number.isInteger(candidate.version)) {
    return { task_id: candidate.id, task_version: candidate.version };
  }
  if (typeof candidate.task_id === 'string' && Number.isInteger(candidate.version)) {
    return { task_id: candidate.task_id, task_version: candidate.version };
  }
  return result;
}

// Repositories report warnings as `{ code, message }` objects or legacy strings.
// The page contract is string[], so keep the code rather than "[object Object]".
function warningCode(warning: unknown): string {
  if (typeof warning === 'string') return warning;
  const code = (warning as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code ? code : JSON.stringify(warning);
}

function normalizePage(page: CanonicalTaskPage, normalize: (task: CanonicalTaskRecord) => CanonicalTaskRecord): CanonicalTaskPage {
  const items = Array.isArray(page.items) ? page.items.map(normalize) : [];
  // An explicit null means that the backend did not request or cannot provide
  // a count. Preserve that evidence instead of turning it into a false exact
  // count derived from the current page.
  const totalCount = page.totalCount !== undefined
    ? page.totalCount
    : (page.total_count !== undefined ? page.total_count : items.length);
  const countStatus = page.countStatus ?? page.count_status ?? 'exact';
  const nextCursor = page.nextCursor ?? page.next_cursor ?? null;
  const readStatus = page.readStatus ?? page.read_status ?? 'complete';
  return {
    ...page,
    items,
    totalCount,
    countStatus,
    nextCursor,
    readStatus,
    total_count: totalCount,
    count_status: countStatus,
    next_cursor: nextCursor,
    read_status: readStatus,
    warnings: items.flatMap((task) => Array.isArray(task.normalization_warnings) ? task.normalization_warnings.map(warningCode) : []),
  };
}

export class CanonicalTaskService {
  private readonly repository: CanonicalTaskRepository;
  private readonly auditRepository?: CanonicalTaskAuditRepository;
  private readonly policy: CanonicalTaskPolicy;
  private readonly operationRepository?: CanonicalTaskOperationRepository;
  private readonly readiness?: CanonicalTaskMutationReadiness;
  private readonly clock: CanonicalTaskClock;
  private readonly baseUrl?: CanonicalTaskBaseUrl;

  constructor(options: CanonicalTaskServiceOptions) {
    if (!options?.repository) throw new Error('Canonical Task repository is required');
    this.repository = options.repository;
    this.auditRepository = options.auditRepository;
    this.policy = options.policy ?? { authorize: () => undefined };
    this.operationRepository = options.operationRepository;
    if (options.readiness != null && typeof options.readiness.assertMutationReady !== 'function') {
      throw new Error('Canonical Task readiness must provide assertMutationReady()');
    }
    this.readiness = options.readiness ?? undefined;
    if ((this.repository.requiresReadiness === true || this.operationRepository?.requiresReadiness === true)
      && !this.readiness) {
      throw new Error('Canonical Task readiness is required for durable persistence or operation coordination');
    }
    this.clock = options.clock ?? (() => new Date());
    this.baseUrl = options.baseUrl;
    if (typeof options.baseUrl === 'string' && options.baseUrl && !validHttpUrl(options.baseUrl)) {
      throw new Error('Canonical Task baseUrl must be an HTTP(S) URL');
    }
  }

  async assertAvailable(): Promise<void> {
    if (this.repository.assertAvailable) {
      await this.read(() => this.repository.assertAvailable!());
    }
  }

  async listTasks(filters: CanonicalTaskListFilters = {}, context: CanonicalTaskContext): Promise<CanonicalTaskPage> {
    const normalizedContext = await this.normalizeContext(context);
    const normalizedFilters = this.normalizeListFilters(filters);
    await this.authorize('list', normalizedContext, undefined, normalizedFilters);
    const scoped = await this.scopeFilters('list', normalizedContext, normalizedFilters);
    const page = await this.read(() => this.repository.list(scoped, ...this.scopeArgs(normalizedContext)));
    return {
      ...normalizePage(page, (task) => this.normalizeResponse(task)),
      as_of: this.clock().toISOString(),
    };
  }

  async searchTasks(filters: CanonicalTaskSearchFilters = {}, context: CanonicalTaskContext): Promise<CanonicalTaskSearchPage> {
    const normalizedContext = await this.normalizeContext(context);
    const normalizedFilters = this.normalizeSearchFilters(filters);
    await this.authorize('search', normalizedContext, undefined, normalizedFilters);
    const scoped = await this.scopeFilters('search', normalizedContext, normalizedFilters);
    if (typeof this.repository.search !== 'function') {
      throw new CanonicalTaskError(
        'task_search_unavailable',
        'Canonical Task search is unavailable',
        503,
      );
    }
    const page = await this.read(() => this.repository.search(scoped, ...this.scopeArgs(normalizedContext)));
    const normalizedPage = normalizePage(page, (task) => this.normalizeResponse(task));
    return {
      ...normalizedPage,
      query: normalizedFilters.q ?? '',
      has_more: Boolean(page.hasMore ?? page.has_more),
      as_of: this.clock().toISOString(),
    };
  }

  async getTask(taskId: string, context: CanonicalTaskContext): Promise<CanonicalTaskRecord> {
    const normalizedId = normalizeString(taskId, 'task_id', { required: true, max: 200 }) as string;
    const normalizedContext = await this.normalizeContext(context);
    const task = await this.read(() => this.repository.get(normalizedId, ...this.scopeArgs(normalizedContext)));
    if (!task) throw new CanonicalTaskError('task_not_found', 'Task was not found', 404, { task_id: normalizedId });
    await this.authorize('read', normalizedContext, task);
    return this.normalizeResponse(task);
  }

  async createTask(input: CanonicalTaskCreateInput, context: CanonicalTaskContext): Promise<CanonicalTaskRecord> {
    const normalizedContext = await this.normalizeContext(context);
    const clientKey = this.requireIdempotencyKey(normalizedContext);
    const payload = this.normalizeCreateInput(input);
    await this.assertMutationReady();
    await this.authorize('create', normalizedContext, undefined, payload);
    const operation = operationKey(normalizedContext, clientKey, 'api:');
    // Preserve pre-record-kind create fingerprints, including persisted replays.
    // Explicit work and omitted work describe the same command.
    const fingerprintPayload = { ...payload };
    if (fingerprintPayload.record_kind === 'work') delete fingerprintPayload.record_kind; if (omitDefaultExecutionModeForFingerprint(fingerprintPayload.execution_mode)) delete fingerprintPayload.execution_mode;
    const inputFingerprint = fingerprint(fingerprintPayload);
    const recover = async (): Promise<CanonicalTaskOperationRecovery<CanonicalTaskRecord>> => {
      await this.assertMutationReady();
      const existing = await this.read(() => this.repository.findByIdempotencyKey(operation, ...this.scopeArgs(normalizedContext)));
      if (!existing) return { recovered: false };
      const existingFingerprint = extractPersistedFingerprint(existing);
      if (existingFingerprint && existingFingerprint !== inputFingerprint) {
        throw new CanonicalTaskError('idempotency_conflict', 'The idempotency key was already used for another task', 409, {
          idempotency_key: clientKey,
        });
      }
      // Recovery is a fresh authorization boundary. A persisted operation is
      // never trusted merely because its idempotency key matches.
      await this.authorize('read', normalizedContext, existing);
      return { recovered: true, result: this.normalizeResponse(existing) };
    };
    const transactionalAudit = typeof this.repository.createWithAudit === 'function'
      && this.auditRepository?.supportsTransactionClient === true;
    let auditedInTransaction = false;
    const run = async (): Promise<CanonicalTaskRecord> => {
      const recovered = await recover();
      if (recovered.recovered && recovered.result) return recovered.result;
      await this.assertMutationReady();
      const input = {
        ...payload,
        status: 'pending',
        version: 1,
        idempotency_key: operation,
        payload_fingerprint: inputFingerprint,
      };
      if (transactionalAudit) {
        return this.read(() => this.repository.createWithAudit!(input, async (created, client) => {
          const normalizedCreated = this.normalizeResponse(created);
          await this.audit(
            normalizedContext,
            'canonical_task.created',
            normalizedCreated,
            { before: null, after: normalizedCreated },
            operation,
            inputFingerprint,
            client,
          );
          auditedInTransaction = true;
        }, ...this.scopeArgs(normalizedContext)));
      }
      const created = await this.read(() => this.repository.create(input, ...this.scopeArgs(normalizedContext)));
      return this.normalizeResponse(created);
    };
    const result = await this.executeOperation({
      scope: 'canonical_task',
      operationKey: operation,
      fingerprint: inputFingerprint,
      projectResult: projectTaskResult,
      recover,
      run,
    });
    if (normalizedContext.storageScope !== undefined) await this.authorize('read', normalizedContext, result);
    const normalized = this.normalizeResponse(result);
    if (!auditedInTransaction) {
      // Audit each invocation, including a replay/recovery. The deterministic
      // entry id lets an upsert sink collapse retries without losing evidence
      // that the audit write was attempted again.
      await this.audit(
        normalizedContext,
        'canonical_task.created',
        normalized,
        { before: null, after: normalized },
        operation,
        inputFingerprint,
      );
    }
    return normalized;
  }

  async updateTask(taskId: string, input: CanonicalTaskUpdateInput & { expected_version?: number }, expectedVersion: number, context: CanonicalTaskContext): Promise<CanonicalTaskRecord>;
  async updateTask(taskId: string, input: CanonicalTaskUpdateInput & { expected_version?: number }, context: CanonicalTaskContext): Promise<CanonicalTaskRecord>;
  async updateTask(taskId: string, input: CanonicalTaskUpdateInput & { expected_version?: number }, expectedVersionOrContext: number | CanonicalTaskContext, maybeContext?: CanonicalTaskContext): Promise<CanonicalTaskRecord> {
    const expectedVersion = typeof expectedVersionOrContext === 'number'
      ? expectedVersionOrContext
      : input.expected_version;
    const context = typeof expectedVersionOrContext === 'number' ? maybeContext : expectedVersionOrContext;
    const normalizedContext = await this.normalizeContext(context as CanonicalTaskContext);
    const patch = this.normalizeUpdateInput(input);
    const expected = this.requireExpectedVersion(expectedVersion);
    return this.versionedMutation({
      taskId,
      expectedVersion: expected,
      context: normalizedContext,
      action: 'update',
      patch,
    });
  }

  async transitionTask(taskId: string, status: unknown, expectedVersion: number, context: CanonicalTaskContext, input?: {
    waitingOn?: unknown;
    waitingOnPersonId?: unknown;
    reviewAt?: unknown;
  }): Promise<CanonicalTaskRecord>;
  async transitionTask(taskId: string, input: {
    to_status?: unknown;
    expected_version?: number;
    waiting_on?: unknown;
    waiting_on_person_id?: unknown;
    review_at?: unknown;
  }, context: CanonicalTaskContext): Promise<CanonicalTaskRecord>;
  async transitionTask(taskId: string, statusOrInput: unknown, expectedVersionOrContext: number | CanonicalTaskContext, maybeContext?: CanonicalTaskContext, maybeInput: {
    waitingOn?: unknown;
    waitingOnPersonId?: unknown;
    reviewAt?: unknown;
  } = {}): Promise<CanonicalTaskRecord> {
    const legacyInput = statusOrInput && typeof statusOrInput === 'object' ? statusOrInput as Record<string, unknown> : null;
    const status = legacyInput ? legacyInput.to_status : statusOrInput;
    const expectedVersion = legacyInput ? legacyInput.expected_version : expectedVersionOrContext;
    const context = legacyInput ? expectedVersionOrContext : maybeContext;
    const input = legacyInput
      ? { waitingOn: legacyInput.waiting_on, waitingOnPersonId: legacyInput.waiting_on_person_id, reviewAt: legacyInput.review_at }
      : maybeInput;
    const normalizedContext = await this.normalizeContext(context as CanonicalTaskContext);
    const expected = this.requireExpectedVersion(expectedVersion);
    if (!isCanonicalTaskStatus(status)) failValidation({ to_status: ['invalid_status'] });
    const patch: JsonRecord = { status };
    if (status === 'waiting') {
      if (input.waitingOn == null || !String(input.waitingOn).normalize('NFKC').trim()) {
        failValidation({ waiting_on: ['required_for_waiting'] });
      }
      patch.waiting_on = normalizeString(input.waitingOn, 'waiting_on', { required: true, max: 500 });
      // The person is optional and always replaced, so waiting on a condition clears an earlier person.
      patch.waiting_on_person_id = normalizeWaitingOnPersonId(input.waitingOnPersonId);
      patch.review_at = normalizeIsoDate(input.reviewAt, 'review_at');
    } else {
      patch.waiting_on = input.waitingOn === undefined ? null : normalizeString(input.waitingOn, 'waiting_on', { max: 500 });
      patch.waiting_on_person_id = input.waitingOnPersonId === undefined ? null : normalizeWaitingOnPersonId(input.waitingOnPersonId);
      patch.review_at = input.reviewAt === undefined ? null : normalizeIsoDate(input.reviewAt, 'review_at');
    }
    return this.versionedMutation({
      taskId,
      expectedVersion: expected,
      context: normalizedContext,
      action: 'transition',
      patch,
      transitionStatus: status,
    });
  }

  async deleteTask(taskId: string, expectedVersion: number, context: CanonicalTaskContext): Promise<{ task_id: string; deleted: true; version: number }>;
  async deleteTask(taskId: string, input: { expected_version?: number }, context: CanonicalTaskContext): Promise<{ task_id: string; deleted: true; version: number }>;
  async deleteTask(taskId: string, expectedVersionOrInput: number | { expected_version?: number }, context: CanonicalTaskContext): Promise<{ task_id: string; deleted: true; version: number }> {
    const normalizedId = normalizeString(taskId, 'task_id', { required: true, max: 200 }) as string;
    const normalizedContext = await this.normalizeContext(context);
    const version = this.requireExpectedVersion(typeof expectedVersionOrInput === 'number'
      ? expectedVersionOrInput
      : expectedVersionOrInput.expected_version);
    const clientKey = this.requireIdempotencyKey(normalizedContext);
    await this.assertMutationReady();
    // A prepared-delete coordinator owns the durable operation lookup. Do not
    // require the row to remain visible before entering it: a completed
    // operation may legitimately recover after the delete removed the row.
    // The fallback path still performs the ordinary read and authorization
    // checks before invoking the local operation runner.
    let task: CanonicalTaskRecord | null = null;
    if (this.operationRepository?.executePreparedDelete) {
      // Read and authorize a visible task before entering the coordinator. A
      // completed replay can legitimately have no row, so absence is left to
      // the durable snapshot reauthorization below.
      task = await this.read(() => this.repository.get(normalizedId, ...this.scopeArgs(normalizedContext)));
      if (task) {
        await this.authorize('delete', normalizedContext, task);
        this.assertGeneralMutationAllowed(task);
        this.assertVersion(task, version);
      }
    } else {
      task = await this.read(() => this.repository.get(normalizedId, ...this.scopeArgs(normalizedContext)));
      if (!task) throw new CanonicalTaskError('task_not_found', 'Task was not found', 404, { task_id: normalizedId });
      await this.authorize('delete', normalizedContext, task);
      this.assertGeneralMutationAllowed(task);
      this.assertVersion(task, version);
    }
    // The client key identifies the delete command. The task/version claim is
    // carried separately so an operation coordinator can atomically claim the
    // exact row version without allowing another actor to replay the command.
    const operation = operationKey(normalizedContext, clientKey, 'delete:');
    const scopePrefix = normalizedContext.storageScope === undefined ? '' : `${Buffer.from(normalizedContext.storageScope).toString('base64url')}:`;
    const versionClaimKey = `task-version:${scopePrefix}${normalizedId}:${version}`;
    const versionFingerprint = fingerprint({
      kind: 'delete',
      ...(normalizedContext.storageScope === undefined ? {} : { storageScope: normalizedContext.storageScope }),
      taskId: normalizedId,
      expectedVersion: version,
    });
    const actorNamespace = scopedNamespace(normalizedContext);
    const operationFingerprint = fingerprint({
      kind: 'delete',
      ...(normalizedContext.storageScope === undefined ? {} : { storageScope: normalizedContext.storageScope }),
      taskId: normalizedId,
      expectedVersion: version,
      principalNamespace: actorNamespace,
    });
    const result: CanonicalTaskDeleteResult = {
      task_id: normalizedId,
      deleted: true,
      version: version + 1,
    };
    const prepare = async (): Promise<{
      result: CanonicalTaskDeleteOperationResult;
      task: CanonicalTaskRecord;
      authorizationSnapshot: JsonRecord;
    }> => {
      await this.assertMutationReady();
      const current = await this.read(() => this.repository.get(normalizedId, ...this.scopeArgs(normalizedContext)));
      if (!current) throw new CanonicalTaskError('task_not_found', 'Task was not found', 404, { task_id: normalizedId });
      await this.authorize('delete', normalizedContext, current);
      this.assertGeneralMutationAllowed(current);
      this.assertVersion(current, version);
      task = current;
      return {
        result: {
          ...result,
          _audit_source_refs: Array.isArray(current.source_refs) ? current.source_refs : [],
          ...(normalizedContext.storageScope === undefined ? {} : { _storage_scope: normalizedContext.storageScope }),
        },
        task: current,
        authorizationSnapshot: {
          task_id: normalizedId,
          task_version: current.version,
          ...(normalizedContext.storageScope === undefined ? {} : { storage_scope: normalizedContext.storageScope }),
          actor: normalizedContext.principal,
          auth_source: normalizedContext.authSource ?? null,
          task: current,
        },
      };
    };
    const findTask = async (): Promise<CanonicalTaskRecord | null> =>
      this.read(() => this.repository.get(normalizedId, ...this.scopeArgs(normalizedContext))).then((current) => {
        if (current) task = current;
        return current;
      });
    const removeTask = async (current?: CanonicalTaskRecord): Promise<void> => {
      await this.assertMutationReady();
      const taskToRemove = current ?? await this.read(() => this.repository.get(normalizedId, ...this.scopeArgs(normalizedContext)));
      if (!taskToRemove) throw new CanonicalTaskError('task_not_found', 'Task was not found', 404, { task_id: normalizedId });
      task = taskToRemove;
      // The coordinator may call removeTask after an earlier prepare step.
      // Recheck the current policy at the destructive boundary so a revoked
      // actor cannot delete a task using a previously prepared authorization.
      await this.authorize('delete', normalizedContext, taskToRemove);
      this.assertGeneralMutationAllowed(taskToRemove);
      this.assertVersion(taskToRemove, version);
      await this.read(() => this.repository.delete(normalizedId, version, ...this.scopeArgs(normalizedContext)));
    };
    const authorizeReplay = async (authorizationSnapshot: JsonRecord): Promise<void> => {
      await this.assertMutationReady();
      const snapshotTask = authorizationSnapshot?.task;
      if (!snapshotTask || typeof snapshotTask !== 'object' || Array.isArray(snapshotTask)) {
        throw new CanonicalTaskError(
          'canonical_task_authorization_snapshot_unavailable',
          'Completed Canonical Task delete operation has no authorization snapshot',
          503,
        );
      }
      const taskSnapshot = snapshotTask as CanonicalTaskRecord;
      if (authorizationSnapshot.task_id !== normalizedId
        || authorizationSnapshot.task_version !== version
        || taskSnapshot.id !== normalizedId
        || taskSnapshot.version !== version) {
        throw new CanonicalTaskError(
          'canonical_task_authorization_snapshot_unavailable',
          'Completed Canonical Task delete operation has an invalid authorization snapshot',
          503,
        );
      }
      const snapshotScope = authorizationSnapshot.storage_scope;
      if (snapshotScope !== normalizedContext.storageScope
        && (snapshotScope !== undefined || normalizedContext.storageScope !== undefined)) {
        throw new CanonicalTaskError('task_not_found', 'Task was not found', 404);
      }
      await this.authorize('delete', normalizedContext, taskSnapshot);
      this.assertGeneralMutationAllowed(taskSnapshot);
    };
    let deleted: CanonicalTaskDeleteOperationResult;
    if (this.operationRepository?.executePreparedDelete) {
      deleted = await this.operationRepository.executePreparedDelete({
        scope: 'canonical_task',
        operationKey: operation,
        fingerprint: operationFingerprint,
        versionFingerprint,
        versionClaimKey,
        principalNamespace: actorNamespace,
        ...(normalizedContext.storageScope === undefined ? {} : { storageScope: normalizedContext.storageScope }),
        prepare,
        findTask,
        removeTask,
        authorizeReplay,
        projectResult: projectTaskResult,
      });
    } else {
      deleted = await this.executeOperation({
        scope: 'canonical_task',
        operationKey: operation,
        fingerprint: operationFingerprint,
        projectResult: projectTaskResult,
        run: async () => {
          const prepared = await prepare();
          await removeTask(prepared.task);
          return prepared.result;
        },
      });
    }
    if (normalizedContext.storageScope !== undefined && deleted._storage_scope !== normalizedContext.storageScope) {
      throw new CanonicalTaskError('task_not_found', 'Task was not found', 404);
    }
    // A completed replay may return without prepare/findTask, because the
    // durable operation result is sufficient. Keep the audit target stable in
    // that case while avoiding a second task-store read that would turn a
    // successful replay into task_not_found.
    const publicDeleted: CanonicalTaskDeleteResult = {
      task_id: deleted.task_id,
      deleted: true,
      version: deleted.version,
    };
    const auditSourceRefs = Array.isArray(task?.source_refs)
      ? task.source_refs
      : (Array.isArray(deleted._audit_source_refs) ? deleted._audit_source_refs : null);
    // A legacy completed operation may only contain the public delete result.
    // Do not synthesize source_refs: [] in that case, because an audit upsert
    // would erase the source references recorded by the original execution.
    if (!task && auditSourceRefs === null) return publicDeleted;
    const auditTask = task ?? {
      id: normalizedId,
      version,
      title: '',
      status: 'pending' as const,
      priority: 'medium' as const,
      source_refs: auditSourceRefs ?? [],
    };
    await this.audit(
      normalizedContext,
      'canonical_task.deleted',
      auditTask,
      { before: { task_id: normalizedId, version }, after: null },
      operation,
      operationFingerprint,
    );
    return publicDeleted;
  }

  private async versionedMutation(input: {
    taskId: string;
    expectedVersion: number;
    context: CanonicalTaskContext;
    action: 'update' | 'transition';
    patch: JsonRecord;
    transitionStatus?: CanonicalTaskStatus;
  }): Promise<CanonicalTaskRecord> {
    const taskId = normalizeString(input.taskId, 'task_id', { required: true, max: 200 }) as string;
    const expectedVersion = this.requireExpectedVersion(input.expectedVersion);
    await this.assertMutationReady();
    const current = await this.read(() => this.repository.get(taskId, ...this.scopeArgs(input.context)));
    if (!current) throw new CanonicalTaskError('task_not_found', 'Task was not found', 404, { task_id: taskId });
    await this.authorize(input.action, input.context, current, input.patch);
    // Reject known ledger records before claiming a coordinated operation.
    // PostgreSQL also checks the kind in the UPDATE to close concurrent changes.
    this.assertGeneralMutationAllowed(current);
    const operation = operationKey(input.context, `${taskId}:${expectedVersion}`, `${input.action}:`);
    const mutationTimestamp = this.clock().toISOString();
    const patch = {
      ...input.patch,
      version: expectedVersion + 1,
      updated_at: mutationTimestamp,
      ...(input.action === 'transition'
        ? { completed_at: input.transitionStatus === 'completed' ? mutationTimestamp : null }
        : {}),
    };
    // Keep this fingerprint independent of the wall clock. A restart may
    // reconstruct the same command at a different instant, while the marker
    // must still identify the already-applied mutation.
    const fingerprintOperation = input.action === 'update'
      && Object.prototype.hasOwnProperty.call(input.patch, 'source_refs_append')
      ? sourceRefsAppendFingerprint
      : fingerprint;
    const operationFingerprint = fingerprintOperation({
      action: input.action,
      taskId,
      expectedVersion,
      patch: input.patch,
      transitionStatus: input.transitionStatus ?? null,
      principal: input.context.principal,
      ...(input.context.storageScope === undefined ? {} : { storageScope: input.context.storageScope }),
    });
    const wasApplied = (candidate: CanonicalTaskRecord): boolean =>
      candidate.version === expectedVersion + 1
      && candidate._last_operation_key === operation
      && candidate._last_operation_fingerprint === operationFingerprint;
    const assertEffectiveDates = (candidate: CanonicalTaskRecord): void => {
      if ('start_at' in input.patch || 'due_at' in input.patch) {
        assertStartNotAfterDue(
          ('start_at' in input.patch ? input.patch.start_at : candidate.start_at) as string | null,
          ('due_at' in input.patch ? input.patch.due_at : candidate.due_at) as string | null,
        );
      }
    };
    if (!wasApplied(current)) {
      this.assertVersion(current, expectedVersion);
      assertEffectiveDates(current);
      if (input.transitionStatus && !canTransitionCanonicalTaskStatus(current.status, input.transitionStatus)) {
        throw new CanonicalTaskError('invalid_transition', `Cannot transition task from ${current.status} to ${input.transitionStatus}`, 409, {
          from: current.status,
          to: input.transitionStatus,
        }, { currentTask: this.normalizeResponse(current) });
      }
    }
    const recover = async (): Promise<CanonicalTaskOperationRecovery<CanonicalTaskRecord>> => {
      await this.assertMutationReady();
      const latest = await this.read(() => this.repository.get(taskId, ...this.scopeArgs(input.context)));
      if (!latest) throw new CanonicalTaskError('task_not_found', 'Task was not found', 404, { task_id: taskId });
      await this.authorize(input.action, input.context, latest, input.patch);
      this.assertGeneralMutationAllowed(latest);
      if (wasApplied(latest)) return { recovered: true, result: this.normalizeResponse(latest) };
      this.assertVersion(latest, expectedVersion);
      assertEffectiveDates(latest);
      if (input.transitionStatus && !canTransitionCanonicalTaskStatus(latest.status, input.transitionStatus)) {
        throw new CanonicalTaskError('invalid_transition', `Cannot transition task from ${latest.status} to ${input.transitionStatus}`, 409, {
          from: latest.status,
          to: input.transitionStatus,
        }, { currentTask: this.normalizeResponse(latest) });
      }
      return { recovered: false };
    };
    const run = async (): Promise<CanonicalTaskRecord> => {
      await this.assertMutationReady();
      const latest = await this.read(() => this.repository.get(taskId, ...this.scopeArgs(input.context)));
      if (!latest) throw new CanonicalTaskError('task_not_found', 'Task was not found', 404, { task_id: taskId });
      this.assertGeneralMutationAllowed(latest);
      if (wasApplied(latest)) return this.normalizeResponse(latest);
      this.assertVersion(latest, expectedVersion);
      assertEffectiveDates(latest);
      if (input.transitionStatus && !canTransitionCanonicalTaskStatus(latest.status, input.transitionStatus)) {
        throw new CanonicalTaskError('invalid_transition', `Cannot transition task from ${latest.status} to ${input.transitionStatus}`, 409, {
          from: latest.status,
          to: input.transitionStatus,
        }, { currentTask: this.normalizeResponse(latest) });
      }
      const persistedPatch: JsonRecord = { ...patch };
      if (input.action === 'update' && 'source_refs_append' in input.patch) {
        const additions = input.patch.source_refs_append;
        if (!Array.isArray(additions)) {
          fail('validation_error', 'source_refs_append must be an array of plain JSON objects', 400, { field: 'source_refs_append' });
        }
        delete persistedPatch.source_refs_append;
        persistedPatch.source_refs = mergeSourceRefs(latest.source_refs, additions);
      }
      const updated = await this.read(() => this.repository.update(taskId, {
        ...persistedPatch,
        _last_operation_key: operation,
        _last_operation_fingerprint: operationFingerprint,
      }, ...this.scopeArgs(input.context)));
      return this.normalizeResponse(updated);
    };
    const result = await this.executeOperation({
      scope: 'canonical_task',
      operationKey: operation,
      fingerprint: operationFingerprint,
      projectResult: projectTaskResult,
      recover,
      run,
    });
    if (input.context.storageScope !== undefined) await this.authorize(input.action, input.context, result, input.patch);
    const normalized = this.normalizeResponse(result);
    const auditAction: CanonicalTaskAuditAction = input.action === 'update'
      ? 'canonical_task.updated'
      : 'canonical_task.transitioned';
    const changes: JsonRecord = input.action === 'update'
      ? {
          before: { version: expectedVersion },
          after: { version: normalized.version },
          fields: input.patch,
        }
      : {
          before: { version: expectedVersion },
          after: { status: normalized.status, version: normalized.version },
          transition: {
            to_status: input.transitionStatus,
            ...(input.patch.waiting_on !== undefined ? { waiting_on: input.patch.waiting_on } : {}),
            ...(input.patch.waiting_on_person_id !== undefined ? { waiting_on_person_id: input.patch.waiting_on_person_id } : {}),
            ...(input.patch.review_at !== undefined ? { review_at: input.patch.review_at } : {}),
          },
        };
    await this.audit(input.context, auditAction, normalized, changes, operation, operationFingerprint);
    return normalized;
  }

  private normalizeCreateInput(input: CanonicalTaskCreateInput): JsonRecord {
    if (!input || typeof input !== 'object') fail('validation_error', 'Task input is required');
    const unknownFields = Object.keys(input).filter((field) => !CREATE_FIELDS.has(field));
    if (unknownFields.length > 0) fail('validation_error', 'Task input contains unsupported fields', 400, { fields: unknownFields });
    const recordKind = input.record_kind === undefined ? 'work' : input.record_kind;
    if (!isCanonicalTaskRecordKind(recordKind)) fail('validation_error', 'record_kind is invalid', 400, { field: 'record_kind' }); const executionMode = normalizeExecutionModeForCreate(input.execution_mode); if (executionMode === null) fail('validation_error', 'execution_mode is invalid', 400, { field: 'execution_mode' });
    for (const field of ['ledger_attributes', 'ledger_agreed']) {
      if (recordKind === 'work' && Object.prototype.hasOwnProperty.call(input, field)) {
        fail('validation_error', `${field} requires a ledger record`, 400, { field });
      }
    }
    if (input.ledger_attributes != null && !isPlainJsonObject(input.ledger_attributes)) {
      fail('validation_error', 'ledger_attributes must be an object', 400, { field: 'ledger_attributes' });
    }
    if (input.ledger_attributes != null) {
      assertJsonValue(input.ledger_attributes, 'ledger_attributes');
      if (Buffer.byteLength(JSON.stringify(input.ledger_attributes), 'utf8') > MAX_LEDGER_ATTRIBUTES_JSON_BYTES) {
        fail('validation_error', 'ledger_attributes exceeds the maximum JSON size', 400, { field: 'ledger_attributes' });
      }
    }
    if (input.ledger_agreed != null && (typeof input.ledger_agreed !== 'boolean' || recordKind !== 'requirement')) {
      fail('validation_error', 'ledger_agreed requires a requirement and a boolean or null', 400, { field: 'ledger_agreed' });
    }
    const title = normalizeString(input.title, 'title', { required: true, max: MAX_TITLE_LENGTH }) as string;
    const priority = input.priority == null || input.priority === '' ? 'medium' : String(input.priority);
    if (!isCanonicalTaskPriority(priority)) fail('validation_error', 'priority is invalid', 400, { field: 'priority' });
    const purposeLabel = normalizePurposeLabel(input.purpose_label);
    const waitingOnPersonId = normalizeWaitingOnPersonId(input.waiting_on_person_id);
    const completionContract = normalizeCompletionContract(input.completion_contract);
    const startAt = normalizeIsoDate(input.start_at, 'start_at');
    const dueAt = normalizeIsoDate(input.due_at, 'due_at');
    assertStartNotAfterDue(startAt, dueAt);
    return {
      record_kind: recordKind, execution_mode: executionMode,
      ...(input.ledger_attributes != null ? { ledger_attributes: input.ledger_attributes } : {}),
      ...(input.ledger_agreed != null ? { ledger_agreed: input.ledger_agreed } : {}),
      ...(completionContract ? { completion_contract: completionContract } : {}),
      title,
      description: normalizeString(input.description, 'description', { max: 10000, multiline: true }),
      priority,
      assignee_person_id: normalizeString(input.assignee_person_id, 'assignee_person_id', { max: 200 }),
      due_at: dueAt,
      waiting_on: normalizeString(input.waiting_on, 'waiting_on', { max: 500 }),
      review_at: normalizeIsoDate(input.review_at, 'review_at'),
      source_refs: normalizeSourceRefs(input.source_refs) ?? [],
      project_codes: normalizeProjectCodes(input.project_codes) ?? [],
      // Only a label that is there is written, so a store without the column still accepts unlabelled work.
      ...(purposeLabel ? { purpose_label: purposeLabel } : {}),
      // Likewise only a start date that is there is written.
      ...(startAt ? { start_at: startAt } : {}),
      // Likewise only a person that is there is written.
      ...(waitingOnPersonId ? { waiting_on_person_id: waitingOnPersonId } : {}),
    };
  }

  private assertGeneralMutationAllowed(task: CanonicalTaskRecord): void {
    // Older host repositories may omit the field. They keep their historical
    // mutation behavior; the PostgreSQL adapter rejects every persisted non-work value.
    if (task.record_kind !== undefined && task.record_kind !== 'work') {
      fail('ledger_record_use_ledger_api', 'Use the ledger API to mutate this record', 409);
    }
  }

  private normalizeUpdateInput(input: CanonicalTaskUpdateInput): JsonRecord {
    if (!input || typeof input !== 'object') fail('validation_error', 'Task update is required');
    const hasSourceRefsAppend = Object.prototype.hasOwnProperty.call(input, 'source_refs_append');
    if ('source_refs_append' in input) {
      const descriptor = Object.getOwnPropertyDescriptor(input, 'source_refs_append');
      if (!hasSourceRefsAppend || !descriptor || !('value' in descriptor)) {
        fail('validation_error', 'source_refs_append must be an own data property', 400, { field: 'source_refs_append' });
      }
    }
    const unknownFields = Object.keys(input).filter((field) => !MUTABLE_FIELDS.has(field));
    if (unknownFields.length > 0) fail('validation_error', 'Task update contains unsupported fields', 400, { fields: unknownFields });
    const patch: JsonRecord = {}; if ('execution_mode' in input) { const executionMode = normalizeExecutionModeForUpdate(input.execution_mode); if (executionMode === null) fail('validation_error', 'execution_mode is invalid', 400, { field: 'execution_mode' }); if (executionMode !== undefined) patch.execution_mode = executionMode; }
    if ('completion_contract' in input) patch.completion_contract = normalizeCompletionContract(input.completion_contract);
    if ('title' in input) patch.title = normalizeString(input.title, 'title', { required: true, max: MAX_TITLE_LENGTH });
    if ('description' in input) patch.description = normalizeString(input.description, 'description', { max: 10000, multiline: true });
    if ('priority' in input) {
      const priority = input.priority == null || input.priority === '' ? null : String(input.priority);
      if (priority != null && !isCanonicalTaskPriority(priority)) fail('validation_error', 'priority is invalid', 400, { field: 'priority' });
      patch.priority = priority;
    }
    if ('assignee_person_id' in input) patch.assignee_person_id = normalizeString(input.assignee_person_id, 'assignee_person_id', { max: 200 });
    if ('start_at' in input) patch.start_at = normalizeIsoDate(input.start_at, 'start_at');
    if ('due_at' in input) patch.due_at = normalizeIsoDate(input.due_at, 'due_at');
    if ('start_at' in patch && 'due_at' in patch) assertStartNotAfterDue(patch.start_at as string | null, patch.due_at as string | null);
    if ('waiting_on' in input) patch.waiting_on = normalizeString(input.waiting_on, 'waiting_on', { max: 500 });
    if ('waiting_on_person_id' in input) patch.waiting_on_person_id = normalizeWaitingOnPersonId(input.waiting_on_person_id);
    if ('review_at' in input) patch.review_at = normalizeIsoDate(input.review_at, 'review_at');
    if ('source_refs' in input && hasSourceRefsAppend) {
      fail('validation_error', 'source_refs and source_refs_append cannot be combined', 400, {
        fields: ['source_refs', 'source_refs_append'],
      });
    }
    if ('source_refs' in input) patch.source_refs = normalizeSourceRefs(input.source_refs) ?? [];
    if (hasSourceRefsAppend) {
      const descriptor = Object.getOwnPropertyDescriptor(input, 'source_refs_append');
      // The descriptor was checked above before any value access. Reuse its
      // data value so a getter cannot run between validation and normalization.
      patch.source_refs_append = normalizeSourceRefsAppend(descriptor?.value) ?? [];
    }
    if ('project_codes' in input) patch.project_codes = normalizeProjectCodes(input.project_codes) ?? [];
    if ('purpose_label' in input) patch.purpose_label = normalizePurposeLabel(input.purpose_label);
    if (Object.keys(patch).length === 0) fail('validation_error', 'Task update must include at least one mutable field');
    return patch;
  }

  private normalizeListFilters(filters: CanonicalTaskListFilters): CanonicalTaskListFilters {
    const {
      status: _status,
      priority: _priority,
      projectCode: _projectCode,
      project_code: _project_code,
      assigneePersonId: _assigneePersonId,
      dueAfter: _dueAfter,
      dueBefore: _dueBefore,
      cursor: _cursor,
      ...canonicalFilters
    } = filters;
    const statuses = normalizeCollection(filters.statuses ?? filters.status, 'statuses');
    const priorities = normalizeCollection(filters.priorities ?? filters.priority, 'priorities');
    const projectCodes = normalizeProjectCodes(filters.projectCodes ?? filters.projectCode ?? filters.project_code);
    return {
      ...canonicalFilters,
      statuses,
      priorities,
      projectCodes,
      ...optionalFilter('assigneePersonId', normalizeString(filters.assigneePersonId, 'assigneePersonId', { max: 200 })),
      ...optionalFilter('dueAfter', normalizeIsoDate(filters.dueAfter, 'dueAfter')),
      ...optionalFilter('dueBefore', normalizeIsoDate(filters.dueBefore, 'dueBefore')),
      limit: normalizeLimit(filters.limit),
      ...optionalFilter('cursor', normalizeCursor(filters.cursor)),
    };
  }

  private normalizeSearchFilters(filters: CanonicalTaskSearchFilters): CanonicalTaskSearchFilters {
    const normalized = this.normalizeListFilters(filters);
    const rawQuery = filters.q ?? filters.query;
    const query = typeof rawQuery === 'string' ? rawQuery.normalize('NFKC').trim() : '';
    if (!query) failValidation({ query: ['required'] });
    if (/[\u0000-\u001f\u007f]/u.test(query)) failValidation({ query: ['contains_control_characters'] });
    if (query.length > MAX_SEARCH_LENGTH) failValidation({ query: ['too_long'] });
    const q = normalizeString(query, 'query', { required: true, max: MAX_SEARCH_LENGTH }) as string;
    const tokens = q.split(/\s+/u).filter(Boolean);
    const limit = normalizeLimit(filters.limit, 20);
    return { ...normalized, q, query: q, tokens, limit };
  }

  private scopeArgs(context: CanonicalTaskContext): [] | [string] {
    return context.storageScope === undefined ? [] : [context.storageScope];
  }

  private async normalizeContext(context: CanonicalTaskContext): Promise<CanonicalTaskContext> {
    if (!context || typeof context !== 'object') {
      throw new CanonicalTaskError('unauthenticated_context', 'A task context is required', 401);
    }
    let normalized: CanonicalTaskContext;
    try {
      normalized = {
        ...context,
        principal: normalizeCanonicalTaskPrincipal(context.principal),
      };
    } catch (error) {
      throw new CanonicalTaskError('unauthenticated_context', error instanceof Error ? error.message : 'Principal is invalid', 401);
    }
    const fromPolicy = this.policy.normalizeContext
      ? await this.policy.normalizeContext(normalized)
      : normalized;
    try {
      if (fromPolicy.storageScope !== undefined && (typeof fromPolicy.storageScope !== 'string'
        || !fromPolicy.storageScope.trim() || /\p{Cc}/u.test(fromPolicy.storageScope))) {
        throw new Error('Storage scope is invalid');
      }
      return { ...fromPolicy, principal: normalizeCanonicalTaskPrincipal(fromPolicy.principal) };
    } catch (error) {
      throw new CanonicalTaskError('unauthenticated_context', error instanceof Error ? error.message : 'Principal is invalid', 401);
    }
  }

  private async authorize(action: CanonicalTaskAction, context: CanonicalTaskContext, task?: CanonicalTaskRecord | null, input?: unknown): Promise<void> {
    await this.policy.authorize({ action, context, task, input });
  }

  private async assertMutationReady(): Promise<void> {
    if (this.readiness) await this.readiness.assertMutationReady();
  }

  private async scopeFilters<T extends CanonicalTaskListFilters | CanonicalTaskSearchFilters>(operation: 'list' | 'search', context: CanonicalTaskContext, filters: T): Promise<T> {
    if (!this.policy.scopeFilters) return filters;
    const scoped = await this.policy.scopeFilters({ operation, context, filters });
    return { ...filters, ...(scoped ?? {}) } as T;
  }

  private requireIdempotencyKey(context: CanonicalTaskContext): string {
    const key = normalizeString(context.idempotencyKey, 'idempotency_key', { required: true, max: 200 }) as string;
    if (RESERVED_IDEMPOTENCY_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      fail('validation_error', 'idempotency_key uses a reserved prefix', 400, { field: 'idempotency_key' });
    }
    return key;
  }

  private requireExpectedVersion(value: unknown): number {
    const version = Number(value);
    if (!Number.isInteger(version) || version < 1) fail('validation_error', 'expected_version must be a positive integer', 400, { field: 'expected_version' });
    return version;
  }

  private assertVersion(task: CanonicalTaskRecord, expectedVersion: number): void {
    if (task.version !== expectedVersion) {
      throw new CanonicalTaskError('version_conflict', 'Task version is stale', 409, {
        expected_version: expectedVersion,
        actual_version: task.version,
      }, { currentTask: this.normalizeResponse(task) });
    }
  }

  private async executeOperation<T>(request: CanonicalTaskOperationRequest<T>): Promise<T> {
    return this.operationRepository
      ? this.operationRepository.execute(request)
      : request.run();
  }

  private buildAuditEntry(
    context: CanonicalTaskContext,
    action: CanonicalTaskAuditAction,
    task: CanonicalTaskRecord,
    changes: JsonRecord,
    operationKey: string,
    operationFingerprint: string,
  ): CanonicalTaskAuditEntry | null {
    if (!this.auditRepository) return null;
    const actor = context.auditPrincipal
      ? normalizeCanonicalTaskPrincipal(context.auditPrincipal)
      : context.principal;
    const entry: CanonicalTaskAuditEntry = {
      // The operation identity, rather than the returned task payload, is the
      // replay key. A retried command therefore upserts the same audit row
      // even when a repository adds timestamps or other response fields.
      id: `canonical-task:${fingerprint({ action, operationKey, operationFingerprint })}`,
      actor,
      actor_id: actor.id,
      actor_type: actor.type,
      actor_principal: actor,
      actor_namespace: principalNamespace(actor),
      ...(context.storageScope === undefined ? {} : { storage_scope: context.storageScope }),
      auth_source: context.auditAuthSource ?? context.authSource ?? null,
      action,
      target_type: 'canonical_task',
      target_id: task.id,
      changes,
      source_refs: Array.isArray(task.source_refs) ? task.source_refs : [],
    };
    return entry;
  }

  private async audit(
    context: CanonicalTaskContext,
    action: CanonicalTaskAuditAction,
    task: CanonicalTaskRecord,
    changes: JsonRecord,
    operationKey: string,
    operationFingerprint: string,
    client?: CanonicalTaskTransactionClient,
  ): Promise<void> {
    const entry = this.buildAuditEntry(context, action, task, changes, operationKey, operationFingerprint);
    if (!entry) return;
    try {
      await this.auditRepository!.upsertAuditLog(entry, client ? { client } : undefined);
    } catch {
      throw new CanonicalTaskError('task_audit_unavailable', 'Task audit is unavailable', 503);
    }
  }

  private async read<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof CanonicalTaskError) throw error;
      if (error && typeof error === 'object'
        && (error as { code?: unknown }).code === 'ledger_record_use_ledger_api') {
        throw new CanonicalTaskError('ledger_record_use_ledger_api', 'Use the ledger API to mutate this record', 409);
      }
      // Keep the fail-closed backend selection contract observable to the
      // host boundary while still hiding arbitrary storage details.
      if (error && typeof error === 'object'
        && (error as { code?: unknown }).code === 'canonical_task_backend_not_configured') {
        throw new CanonicalTaskError(
          'canonical_task_backend_not_configured',
          'Canonical Task backend is not configured',
          503,
        );
      }
      throw new CanonicalTaskError('task_store_unavailable', 'Task store is unavailable', 503);
    }
  }

  private normalizeResponse(task: CanonicalTaskRecord): CanonicalTaskRecord {
    const response = { ...task } as CanonicalTaskRecord & JsonRecord; response.execution_mode = normalizeStoredExecutionMode(response.execution_mode);
    if (!isCanonicalTaskRecordKind(response.record_kind)) {
      response.record_kind = 'unknown';
      const warnings = Array.isArray(response.normalization_warnings) ? [...response.normalization_warnings] : [];
      if (!warnings.some((warning) => warningCode(warning) === 'unknown_record_kind')) {
        warnings.push({ code: 'unknown_record_kind', message: 'Unknown Task record kind' });
      }
      response.normalization_warnings = warnings;
    }
    delete response._payload_fingerprint;
    delete response._last_operation_key;
    delete response._last_operation_fingerprint;
    const baseUrl = typeof this.baseUrl === 'function' ? this.baseUrl() : this.baseUrl;
    const existingUrl = validHttpUrl(response.web_url);
    const fallbackBaseUrl = validHttpUrl(baseUrl);
    response.web_url = existingUrl
      ?? (fallbackBaseUrl ? `${fallbackBaseUrl.replace(/\/$/u, '')}/api/tasks/${encodeURIComponent(task.id)}` : null);
    if (response.description === undefined) response.description = null;
    if (response.assignee_person_id === undefined) response.assignee_person_id = null;
    if (response.start_at === undefined) response.start_at = null;
    if (response.due_at === undefined) response.due_at = null;
    if (response.waiting_on === undefined) response.waiting_on = null;
    if (response.waiting_on_person_id === undefined) response.waiting_on_person_id = null;
    if (response.review_at === undefined) response.review_at = null;
    if (response.completed_at === undefined) response.completed_at = null;
    if (response.source_refs === undefined) response.source_refs = [];
    if (response.project_codes === undefined) response.project_codes = [];
    if (response.purpose_label === undefined) response.purpose_label = null;
    try {
      response.completion_contract = normalizeCompletionContract(response.completion_contract);
    } catch {
      fail('task_store_invalid', 'Stored Task completion contract is invalid', 503);
    }
    return response;
  }
}

export { canonicalTaskIsVisible, type CanonicalTaskVisibilityScope } from './canonical-task-visibility.js';
