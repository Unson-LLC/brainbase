/** Portable Honcho v3 HTTP boundary and fetch-injected client. Credentials, identity, and transport are host ports. */
export const HONCHO_CONTRACT_VERSION = 'honcho.v1' as const;

export interface HonchoConfig {
  apiUrl: string;
  workspaceId: string;
}

export interface HonchoRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  query?: Record<string, string | number | boolean>;
  body?: Record<string, unknown> | unknown[] | null;
}

export class HonchoContractError extends Error {
  readonly code = 'honcho_contract_invalid';

  constructor(field: string, message = `Honcho field is invalid: ${field}`) {
    super(message);
    this.name = 'HonchoContractError';
  }
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new HonchoContractError(field);
  return value.trim();
}

/**
 * Honcho v3 accepts workspace, peer, and session ids only when they match this pattern
 * (`RESOURCE_NAME_PATTERN` in the server schema, unchanged from v3.0.0).
 */
const HONCHO_RESOURCE_ID_PATTERN = /^[A-Za-z0-9_-]+$/u;

/**
 * Longest id Honcho v3.0.0 accepts (`max_length=100` on workspace, peer, and session ids).
 * Later servers (v3.7.0 and up) allow 512, so 100 is the limit every supported server accepts.
 * Checking it here turns the v3.0.0 HTTP 422 (raised only after the workspace request) into a
 * HonchoContractError before the first fetch.
 */
export const HONCHO_MAX_RESOURCE_ID_LENGTH = 100;

/** Honcho v3 accepts at most this many messages in one batch create (v3.0.0 and later). */
const HONCHO_MAX_MESSAGES_PER_BATCH = 100;

/**
 * Validates every id the client sends (workspace, peer, session, message peer_id, dream
 * observer/observed, queue observer_id) before any fetch, including the workspace create.
 */
function resourceId(value: unknown, field: string): string {
  const id = requiredText(value, field);
  if (!HONCHO_RESOURCE_ID_PATTERN.test(id)) {
    throw new HonchoContractError(field, `Honcho ${field} id must contain only letters, digits, '_' or '-'`);
  }
  if (id.length > HONCHO_MAX_RESOURCE_ID_LENGTH) {
    throw new HonchoContractError(
      field,
      `Honcho ${field} id must be at most ${HONCHO_MAX_RESOURCE_ID_LENGTH} characters (Honcho v3.0.0 limit)`
    );
  }
  return id;
}

export function normalizeHonchoConfig(value: unknown): HonchoConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HonchoContractError('config');
  const candidate = value as Record<string, unknown>;
  const rawUrl = requiredText(candidate.apiUrl, 'apiUrl');
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new HonchoContractError('apiUrl', 'apiUrl must be an absolute URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new HonchoContractError('apiUrl', 'apiUrl must use http or https');
  if (url.username || url.password || url.search || url.hash) {
    throw new HonchoContractError('apiUrl', 'apiUrl must not contain credentials, query, or hash components');
  }
  return {
    apiUrl: url.toString().replace(/\/+$/u, ''),
    workspaceId: requiredText(candidate.workspaceId ?? 'brainbase', 'workspaceId')
  };
}

export function honchoWorkspacePath(workspaceId: string): string {
  return `/v3/workspaces/${encodeURIComponent(requiredText(workspaceId, 'workspaceId'))}`;
}

export function createHonchoRequest(input: HonchoRequest): HonchoRequest {
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(input.method)) {
    throw new HonchoContractError('method');
  }
  const path = requiredText(input.path, 'path');
  if (!path.startsWith('/') || path.includes('://') || path.includes('\n') || path.includes('\r')) {
    throw new HonchoContractError('path');
  }
  if (input.query) {
    for (const [key, value] of Object.entries(input.query)) {
      if (!key || value === undefined || value === null) throw new HonchoContractError('query');
    }
  }
  return {
    method: input.method,
    path,
    query: input.query ? { ...input.query } : undefined,
    body: input.body === undefined ? undefined : input.body === null ? null : structuredClone(input.body)
  };
}

export function honchoRequestUrl(config: HonchoConfig, request: HonchoRequest): string {
  const normalized = normalizeHonchoConfig(config);
  const safeRequest = createHonchoRequest(request);
  const url = new URL(`${normalized.apiUrl}${safeRequest.path}`);
  for (const [key, value] of Object.entries(safeRequest.query ?? {})) url.searchParams.set(key, String(value));
  return url.toString();
}

export interface HonchoMessageInput {
  peer: string;
  content: string;
}

export function normalizeHonchoMessages(value: unknown): HonchoMessageInput[] {
  if (!Array.isArray(value) || value.length === 0) throw new HonchoContractError('messages');
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new HonchoContractError(`messages.${index}`);
    const candidate = item as Record<string, unknown>;
    return {
      peer: requiredText(candidate.peer, `messages.${index}.peer`),
      content: requiredText(candidate.content, `messages.${index}.content`)
    };
  });
}

/** Minimal response surface the client reads. A WHATWG `Response` satisfies it. */
export interface HonchoFetchResponse {
  ok: boolean;
  status: number;
  statusText?: string;
  text(): Promise<string>;
}

export interface HonchoFetchInit {
  method: HonchoRequest['method'];
  headers: Record<string, string>;
  body?: string;
}

/**
 * HTTP port supplied by the host. The host owns credentials (for example an
 * Authorization header added inside this function), retries, and transport.
 */
export type HonchoFetch = (url: string, init: HonchoFetchInit) => Promise<HonchoFetchResponse>;

export interface HonchoClientOptions {
  apiUrl: string;
  workspaceId?: string;
  fetch: HonchoFetch;
}

export interface HonchoSessionContextOptions {
  summary?: boolean;
  tokens?: number;
}

/** Honcho v3 dream types. v3.0.0 accepts only `omni`; later servers add `card_refresh`. */
export type HonchoDreamType = 'omni' | 'card_refresh';

export interface HonchoScheduleDreamOptions {
  dreamType?: HonchoDreamType;
  /** Observed peer; Honcho defaults it to the observer when omitted. */
  observed?: string;
}

export class HonchoApiError extends Error {
  readonly code = 'honcho_api_error';

  constructor(
    readonly status: number,
    statusText: string,
    readonly body: string | undefined
  ) {
    super(`Honcho API error: ${status} ${statusText}`.trim());
    this.name = 'HonchoApiError';
  }
}

type HonchoRecord = Record<string, unknown>;

function listItems(result: unknown): HonchoRecord[] {
  const items = (result as { items?: unknown } | null)?.items;
  return Array.isArray(items) ? (items as HonchoRecord[]) : [];
}

/**
 * Honcho v3 client over a host-injected fetch.
 * Model: Workspace -> Peer -> Session -> Message; every create is get-or-create.
 * It holds no secret and persists nothing; the peer cache lives for the instance only.
 */
export class HonchoClient {
  readonly config: HonchoConfig;
  private readonly fetchImpl: HonchoFetch;
  private workspacePromise: Promise<string> | null = null;
  private readonly peerCache = new Map<string, HonchoRecord>();

  constructor(options: HonchoClientOptions) {
    if (!options || typeof options.fetch !== 'function') throw new HonchoContractError('fetch');
    const config = normalizeHonchoConfig({ apiUrl: options.apiUrl, workspaceId: options.workspaceId });
    this.config = { ...config, workspaceId: resourceId(config.workspaceId, 'workspaceId') };
    this.fetchImpl = options.fetch;
  }

  /** Get or create the configured workspace. Concurrent callers share one request. */
  async init(): Promise<string> {
    if (!this.workspacePromise) {
      this.workspacePromise = this.request<HonchoRecord>('POST', '/v3/workspaces', { id: this.config.workspaceId })
        .then((workspace) => (typeof workspace?.id === 'string' && workspace.id ? workspace.id : this.config.workspaceId))
        .catch((error: unknown) => {
          this.workspacePromise = null;
          throw error;
        });
    }
    return this.workspacePromise;
  }

  async getOrCreatePeer(name: string): Promise<HonchoRecord> {
    const peerName = resourceId(name, 'peer');
    const cached = this.peerCache.get(peerName);
    if (cached) return cached;
    const peer = await this.request<HonchoRecord>('POST', `${await this.workspacePath()}/peers`, { id: peerName });
    this.peerCache.set(peerName, peer);
    return peer;
  }

  async listPeers(): Promise<HonchoRecord[]> {
    return listItems(await this.request('POST', `${await this.workspacePath()}/peers/list`));
  }

  async getOrCreateSession(sessionId: string, metadata: Record<string, unknown> = {}): Promise<HonchoRecord> {
    const id = resourceId(sessionId, 'session');
    return this.request<HonchoRecord>('POST', `${await this.workspacePath()}/sessions`, { id, metadata });
  }

  async listSessions(): Promise<HonchoRecord[]> {
    return listItems(await this.request('POST', `${await this.workspacePath()}/sessions/list`));
  }

  async addMessages(sessionId: string, messages: HonchoMessageInput[]): Promise<unknown> {
    const normalized = normalizeHonchoMessages(messages).map(({ peer, content }, index) => ({
      peer_id: resourceId(peer, `messages.${index}.peer_id`),
      content
    }));
    if (normalized.length > HONCHO_MAX_MESSAGES_PER_BATCH) {
      throw new HonchoContractError('messages', `Honcho accepts at most ${HONCHO_MAX_MESSAGES_PER_BATCH} messages per batch`);
    }
    return this.request('POST', `${await this.sessionPath(sessionId)}/messages`, { messages: normalized });
  }

  async saveConversationTurn(
    sessionId: string,
    userPeer: string,
    assistantPeer: string,
    userContent: string,
    assistantContent: string
  ): Promise<unknown> {
    return this.addMessages(sessionId, [
      { peer: userPeer, content: userContent },
      { peer: assistantPeer, content: assistantContent }
    ]);
  }

  async getMessages(sessionId: string, limit = 50): Promise<HonchoRecord[]> {
    return listItems(await this.request('POST', `${await this.sessionPath(sessionId)}/messages/list`, undefined, { size: limit }));
  }

  async getSessionContext(sessionId: string, options: HonchoSessionContextOptions = {}): Promise<unknown> {
    const { summary = true, tokens = 10000 } = options;
    return this.request('GET', `${await this.sessionPath(sessionId)}/context`, undefined, { summary, tokens });
  }

  async search(query: string): Promise<unknown> {
    const text = requiredText(query, 'query');
    return this.request('POST', `${await this.workspacePath()}/search`, { query: text });
  }

  async scheduleDream(observerPeer: string, sessionId: string, options: HonchoScheduleDreamOptions = {}): Promise<unknown> {
    const { dreamType = 'omni', observed } = options;
    if (dreamType !== 'omni' && dreamType !== 'card_refresh') throw new HonchoContractError('dreamType');
    const body: HonchoRecord = {
      observer: resourceId(observerPeer, 'observer'),
      session_id: resourceId(sessionId, 'session'),
      dream_type: dreamType
    };
    if (observed !== undefined) body.observed = resourceId(observed, 'observed');
    return this.request('POST', `${await this.workspacePath()}/schedule_dream`, body);
  }

  async queueStatus(observerPeer: string, sessionId: string): Promise<unknown> {
    const query = { observer_id: resourceId(observerPeer, 'observer_id'), session_id: resourceId(sessionId, 'session') };
    return this.request('GET', `${await this.workspacePath()}/queue/status`, undefined, query);
  }

  /** True when the Honcho API answers its docs page; transport failures return false. */
  async healthCheck(): Promise<boolean> {
    try {
      const response = await this.fetchImpl(`${this.config.apiUrl}/docs`, { method: 'GET', headers: {} });
      return response.ok;
    } catch {
      return false;
    }
  }

  private async workspacePath(): Promise<string> {
    return honchoWorkspacePath(await this.init());
  }

  /** Validates the session id before the workspace is initialised, so bad input never reaches fetch. */
  private async sessionPath(sessionId: string): Promise<string> {
    const segment = encodeURIComponent(resourceId(sessionId, 'session'));
    return `${await this.workspacePath()}/sessions/${segment}`;
  }

  private async request<T = unknown>(
    method: HonchoRequest['method'],
    path: string,
    body?: HonchoRequest['body'],
    query?: HonchoRequest['query']
  ): Promise<T> {
    const request = createHonchoRequest({ method, path, query, body });
    const init: HonchoFetchInit = { method: request.method, headers: { 'Content-Type': 'application/json' } };
    if (request.body !== undefined && request.body !== null && method !== 'GET' && method !== 'DELETE') {
      init.body = JSON.stringify(request.body);
    }
    const response = await this.fetchImpl(honchoRequestUrl(this.config, request), init);
    if (!response.ok) {
      let errorBody: string | undefined;
      try {
        errorBody = await response.text();
      } catch {
        errorBody = undefined;
      }
      throw new HonchoApiError(response.status, response.statusText ?? '', errorBody);
    }
    const text = await response.text();
    return (text ? JSON.parse(text) : null) as T;
  }
}

export function createHonchoClient(options: HonchoClientOptions): HonchoClient {
  return new HonchoClient(options);
}

export interface HonchoServiceOptions {
  apiUrl?: string;
  workspaceId?: string;
  fetch?: HonchoFetch;
  env?: Readonly<Record<string, string | undefined>>;
  logger?: { info(message: string): void };
}

/** Creates the optional host integration without opening a connection at startup. */
export function createHonchoService({
  env = process.env,
  apiUrl = env.HONCHO_API_URL,
  workspaceId = env.HONCHO_WORKSPACE_ID || 'brainbase',
  fetch: fetchImpl = globalThis.fetch,
  logger,
}: HonchoServiceOptions = {}): HonchoClient | null {
  if (!apiUrl) {
    logger?.info('HonchoService disabled: HONCHO_API_URL not set');
    return null;
  }
  return createHonchoClient({ apiUrl, workspaceId, fetch: fetchImpl });
}
