import {
  PERSONAL_KNOWLEDGE_CONTEXT_VERSION_HEADER,
  PERSONAL_KNOWLEDGE_CONTRACT_VERSION,
  createPersonalKnowledgeClient as createPublicPersonalKnowledgeContractClient,
  validatePersonalKnowledgeContext,
  normalizePersonalKnowledgeApiUrl,
  normalizePersonalKnowledgeSearchInput,
  type PersonalKnowledgeStorageMode,
  type PersonalKnowledgeClient as PublicPersonalKnowledgeContractClient,
  type PersonalKnowledgeContext as PublicPersonalKnowledgeContext,
  type PersonalKnowledgeContextEnvelope as PublicPersonalKnowledgeContextEnvelope,
  type PersonalKnowledgeEventInput,
  type PersonalKnowledgeRegisterEnvelope,
  type PersonalKnowledgeSearchEnvelope,
} from './personal-knowledge.js';

export type PersonalKgStorageMode = PersonalKnowledgeStorageMode;
export { normalizePersonalKnowledgeApiUrl as normalizePersonalKgApiUrl };
export type {
  PersonalKnowledgeContext,
  PersonalKnowledgeEventInput,
  PersonalKnowledgeRegisterEnvelope,
  PersonalKnowledgeSearchEnvelope,
} from './personal-knowledge.js';

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

interface TokenManagerLike {
  getToken(): Promise<string>;
}

export interface PersonalKnowledgeEvent {
  [key: string]: unknown;
}

export interface PersonalKnowledgeClientOptions {
  mode: PersonalKgStorageMode;
  apiUrl: string;
  tokenManager?: TokenManagerLike;
  getToken?: () => Promise<string>;
  fetch?: FetchLike;
}

export class PersonalKnowledgeClientError extends Error {
  readonly status: number | null;
  readonly responseBody: unknown;

  constructor(message: string, { status = null, responseBody = null }: { status?: number | null; responseBody?: unknown } = {}) {
    super(message);
    this.name = 'PersonalKnowledgeClientError';
    this.status = status;
    this.responseBody = responseBody;
  }
}

function parseResponseBody(raw: string): unknown {
  if (!raw.trim()) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function errorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const value = (body as Record<string, unknown>).error;
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return fallback;
}

function requiredReceiptString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new PersonalKnowledgeClientError(`Personal KG response field ${field} must be a non-empty string.`);
  }
  return value;
}

function assertSearchResult(value: unknown): PersonalKnowledgeEvent[] {
  if (!Array.isArray(value)) {
    throw new PersonalKnowledgeClientError('Personal KG search response schema is invalid.');
  }
  return value.map((event, index) => {
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      throw new PersonalKnowledgeClientError(`Personal KG search result ${index} is invalid.`);
    }
    requiredReceiptString((event as Record<string, unknown>).event_id, `results[${index}].event_id`);
    return event as PersonalKnowledgeEvent;
  });
}

function assertRegisterReceipt(value: unknown): PersonalKnowledgeEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PersonalKnowledgeClientError('Personal KG register response schema is invalid.');
  }
  const receipt = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(receipt, 'error')) {
    throw new PersonalKnowledgeClientError('Personal KG register response schema is invalid: the response reported an error.', {
      responseBody: value,
    });
  }
  for (const field of ['event_id', 'owner_person_id', 'organization_id', 'body_hash']) {
    requiredReceiptString(receipt[field], field);
  }
  return receipt;
}

function assertEventInput(event: PersonalKnowledgeEvent): void {
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    throw new Error('Personal KG event must be an object.');
  }

  const forbidden = [
    'owner_person_id',
    'ownerPersonId',
    'organization_id',
    'organizationId',
    'person_entity_id',
    'company_authority_response',
    'destination',
  ];
  if (forbidden.some((field) => Object.prototype.hasOwnProperty.call(event, field))) {
    throw new Error('Personal KG owner, organization, authority, and destination are authentication-derived.');
  }
  const persistedFields = new Set([
    'event_id',
    'occurred_at',
    'captured_at',
    'source',
    'source_pointer',
    'body_hash',
    'body',
    'parent_episode_id',
    'permission_snapshot',
    'sensitivity',
  ]);
  const unknown = Object.keys(event).filter((field) => !persistedFields.has(field));
  if (unknown.length > 0) {
    throw new Error(`Personal KG event contains unsupported fields: ${unknown.join(', ')}.`);
  }
  if (typeof event.body !== 'string' || !event.body.trim()) {
    throw new Error('Personal KG event body must be a non-empty string.');
  }
  if (typeof event.body_hash !== 'string' || !event.body_hash.trim()) {
    throw new Error('Personal KG event body_hash must be a non-empty string.');
  }
}

/** Compatibility client for the pre-v1 bare event and search responses. */
export class PersonalKnowledgeClient {
  readonly mode: PersonalKgStorageMode;
  readonly apiUrl: string;
  private readonly getToken: () => Promise<string>;
  private readonly fetchImpl: FetchLike;

  constructor(options: PersonalKnowledgeClientOptions) {
    if (options.mode !== 'local' && options.mode !== 'managed_cloud') {
      throw new Error('Personal KG storage mode must be local or managed_cloud.');
    }
    this.mode = options.mode;
    this.apiUrl = normalizePersonalKnowledgeApiUrl(options.apiUrl, this.mode);
    if (options.getToken) {
      this.getToken = options.getToken;
    } else if (options.tokenManager?.getToken) {
      this.getToken = () => options.tokenManager!.getToken();
    } else {
      throw new Error('Personal KG client requires an authenticated token manager.');
    }
    this.fetchImpl = options.fetch || ((input, init) => fetch(input, init));
  }

  private async post(path: string, body: unknown): Promise<unknown> {
    const token = await this.getToken();
    if (typeof token !== 'string' || !token.trim()) {
      throw new PersonalKnowledgeClientError('Personal KG authentication token is unavailable.');
    }
    const response = await this.fetchImpl(`${this.apiUrl}${path}`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const responseBody = parseResponseBody(await response.text());
    if (!response.ok) {
      throw new PersonalKnowledgeClientError(
        `Personal KG API error: ${response.status} ${response.statusText || 'Request failed'}: ${errorMessage(responseBody, 'request failed')}`,
        { status: response.status, responseBody },
      );
    }
    return responseBody;
  }

  async search(query: string, limit?: number): Promise<PersonalKnowledgeEvent[]> {
    const input = normalizePersonalKnowledgeSearchInput(query, limit);
    return assertSearchResult(await this.post('/api/personal-knowledge/search', input));
  }

  async register(event: PersonalKnowledgeEvent): Promise<PersonalKnowledgeEvent> {
    assertEventInput(event);
    const result = await this.post('/api/personal-knowledge/events', event);
    return assertRegisterReceipt(result);
  }
}

export function createPersonalKnowledgeClient(options: PersonalKnowledgeClientOptions): PersonalKnowledgeClient {
  return new PersonalKnowledgeClient(options);
}

/** Optional consumer-supplied candidate for the existing v1 contract. */
export interface PersonalKnowledgeContractCandidate {
  PERSONAL_KNOWLEDGE_CONTEXT_VERSION_HEADER?: string;
  PERSONAL_KNOWLEDGE_CONTRACT_VERSION?: number;
  validatePersonalKnowledgeContext?: (value: unknown) => unknown;
  createPersonalKnowledgeClient?: (options: import('./personal-knowledge.js').PersonalKnowledgeClientOptions) => unknown;
}

/** Request-local identity established by the host's verifier. */
export interface VerifiedPersonalKnowledgeAccess {
  token: string;
  personId: string;
  organizationId: string;
  graphOrganizationId?: string;
  projectCode?: string;
}

export interface PublicPersonalKnowledgeClientOptions {
  mode: PersonalKgStorageMode;
  apiUrl: string;
  tokenManager?: TokenManagerLike;
  getToken?: () => Promise<string>;
  fetch?: FetchLike;
  /** Optional local OSS candidate; host auth and transport ports stay injected. */
  commonContract?: PersonalKnowledgeContractCandidate;
  verifiedAccess?: VerifiedPersonalKnowledgeAccess;
}

export class PublicPersonalKnowledgeClientError extends Error {
  readonly status: number | null;
  readonly responseBody: unknown;

  constructor(
    message: string,
    { status = null, responseBody = null }: { status?: number | null; responseBody?: unknown } = {},
  ) {
    super(message);
    this.name = 'PublicPersonalKnowledgeClientError';
    this.status = status;
    this.responseBody = responseBody;
  }
}

function publicContextFromEnvelope(
  value: unknown,
  validateContext: (value: unknown) => unknown = validatePersonalKnowledgeContext,
): PublicPersonalKnowledgeContext {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PublicPersonalKnowledgeClientError('Personal Knowledge context response schema is invalid.');
  }
  const context = (value as Record<string, unknown>).context;
  try {
    return validateContext(context) as PublicPersonalKnowledgeContext;
  } catch (error) {
    throw new PublicPersonalKnowledgeClientError(
      `Personal Knowledge context response schema is invalid: ${error instanceof Error ? error.message : String(error)}`,
      { responseBody: value },
    );
  }
}

/**
 * Consumer adapter for the public Personal Knowledge contract.
 *
 * The organization BFF derives the authenticated context, so the first
 * request discovers it and pins the public client to that exact context.
 * Every later operation is delegated to the public client, which performs a
 * context readback before its one POST and rejects a context mismatch.
 */
export class PublicPersonalKnowledgeClient {
  readonly mode: PersonalKgStorageMode;
  readonly apiUrl: string;
  private readonly getToken: () => Promise<string>;
  private readonly fetchImpl: FetchLike;
  private readonly verifiedAccess?: VerifiedPersonalKnowledgeAccess;
  private readonly commonContract: PersonalKnowledgeContractCandidate | null;
  private client: Promise<PublicPersonalKnowledgeContractClient> | undefined;

  constructor(options: PublicPersonalKnowledgeClientOptions) {
    if (options.mode !== 'local' && options.mode !== 'managed_cloud') {
      throw new Error('Personal KG storage mode must be local or managed_cloud.');
    }
    this.mode = options.mode;
    this.apiUrl = normalizePersonalKnowledgeApiUrl(options.apiUrl, this.mode);
    const access = options.verifiedAccess ? { ...options.verifiedAccess } : undefined;
    const getToken = options.getToken ?? options.tokenManager?.getToken.bind(options.tokenManager)
      ?? (access ? async () => access.token : undefined);
    if (!getToken) {
      throw new Error('Personal Knowledge client requires an authenticated token manager.');
    }
    if (access && (!access.token.trim() || !access.personId.trim() || !access.organizationId.trim())) {
      throw new Error('Personal KG requires a verified authenticated principal.');
    }
    if (access && this.mode === 'managed_cloud' && !access.graphOrganizationId?.trim()) {
      throw new Error('Personal KG requires a verified Graph organization binding.');
    }
    this.verifiedAccess = access;
    this.getToken = async () => {
      const token = await getToken();
      if (access && token !== access.token) {
        throw new Error('Personal KG request token changed after principal verification.');
      }
      return token;
    };
    const fetchImpl: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
    const projectCode = this.mode === 'managed_cloud' ? access?.projectCode : undefined;
    this.fetchImpl = projectCode
      ? (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input.toString());
        url.searchParams.set('project_code', projectCode);
        return fetchImpl(input instanceof Request ? new Request(url, input) : url, init);
      }
      : fetchImpl;
    this.commonContract = options.commonContract || null;
  }

  async getContext(): Promise<PublicPersonalKnowledgeContextEnvelope> {
    const client = await this.getOrCreateClient();
    return client.getContext();
  }

  async register(event: PersonalKnowledgeEventInput): Promise<PersonalKnowledgeRegisterEnvelope> {
    const client = await this.getOrCreateClient();
    return client.register(event);
  }

  async search(query: string, limit?: number): Promise<PersonalKnowledgeSearchEnvelope> {
    const client = await this.getOrCreateClient();
    return client.search(query, limit);
  }

  private getOrCreateClient(): Promise<PublicPersonalKnowledgeContractClient> {
    this.client ??= this.discoverClient().catch((error: unknown) => {
      this.client = undefined;
      throw error;
    });
    return this.client;
  }

  private async discoverClient(): Promise<PublicPersonalKnowledgeContractClient> {
    const candidate = this.commonContract;
    if (candidate && (
      typeof candidate.validatePersonalKnowledgeContext !== 'function'
      || typeof candidate.createPersonalKnowledgeClient !== 'function'
    )) {
      throw new PublicPersonalKnowledgeClientError(
        'Personal Knowledge candidate contract is incomplete.',
      );
    }

    const token = await this.getToken();
    if (typeof token !== 'string' || !token.trim()) {
      throw new PublicPersonalKnowledgeClientError('Personal Knowledge authentication token is unavailable.');
    }

    const response = await this.fetchImpl(`${this.apiUrl}/api/personal-knowledge/context`, {
      method: 'GET',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${token}`,
        [candidate?.PERSONAL_KNOWLEDGE_CONTEXT_VERSION_HEADER || PERSONAL_KNOWLEDGE_CONTEXT_VERSION_HEADER]: String(
          candidate?.PERSONAL_KNOWLEDGE_CONTRACT_VERSION ?? PERSONAL_KNOWLEDGE_CONTRACT_VERSION,
        ),
      },
    });
    const responseBody = parseResponseBody(await response.text());
    if (!response.ok) {
      throw new PublicPersonalKnowledgeClientError(
        `Personal Knowledge API error: ${response.status} ${response.statusText || 'Request failed'}: ${errorMessage(responseBody, 'request failed')}`,
        { status: response.status, responseBody },
      );
    }

    const expectedContext = publicContextFromEnvelope(
      responseBody,
      candidate?.validatePersonalKnowledgeContext
        ? (value) => candidate.validatePersonalKnowledgeContext!(value)
        : validatePersonalKnowledgeContext,
    );
    const access = this.verifiedAccess;
    if (access) {
      if (expectedContext.owner_person_id !== access.personId) {
        throw new Error('Personal KG context owner does not match the authenticated person.');
      }
      if ((this.mode === 'managed_cloud' && expectedContext.scope !== 'organization_private')
        || (expectedContext.scope === 'organization_private'
          && expectedContext.organization_id !== (access.graphOrganizationId ?? access.organizationId))) {
        throw new Error('Personal KG context organization does not match the verified Graph organization.');
      }
    }
    const clientOptions = {
      mode: this.mode,
      apiUrl: this.apiUrl,
      expectedContext,
      getToken: this.getToken,
      fetch: this.fetchImpl,
    };
    return (candidate?.createPersonalKnowledgeClient
      ? candidate.createPersonalKnowledgeClient(clientOptions)
      : createPublicPersonalKnowledgeContractClient(clientOptions)) as PublicPersonalKnowledgeContractClient;
  }
}

export function createPublicPersonalKnowledgeClient(
  options: PublicPersonalKnowledgeClientOptions,
): PublicPersonalKnowledgeClient {
  return new PublicPersonalKnowledgeClient(options);
}
