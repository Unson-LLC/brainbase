import { randomUUID } from 'node:crypto';
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
  validateHeaderValue
} from 'node:http';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import {
  handleMcpProtectedResourceMetadataRequest,
  mcpBearerChallenge,
  type McpProtectedResourceConfig
} from './mcp-protected-resource.js';

const DEFAULT_BODY_LIMIT_BYTES = 1024 * 1024;
const DEFAULT_MCP_PATH = '/mcp';
const DEFAULT_HEALTH_PATH = '/health';

type MaybePromise<T> = T | Promise<T>;

export interface StreamableHttpRequestScope<Auth = AuthInfo> {
  requestId: string;
  method: string;
  path: string;
  auth?: Auth;
  sessionId?: string;
}

export interface StreamableHttpRequestScopeInput<Auth = AuthInfo> {
  request: IncomingMessage;
  requestId: string;
  auth?: Auth;
  sessionId?: string;
  /** The parsed JSON-RPC body of a POST request. */
  body?: unknown;
}

export interface StreamableHttpAuthorizeInput<Auth = AuthInfo> {
  request: IncomingMessage;
  path: string;
  auth?: Auth;
  body?: unknown;
}

/**
 * Throw from authenticate, authorize, requestScope, or createServer to answer
 * with a host-chosen status, body, and headers instead of the generic error.
 */
export class StreamableHttpRejection extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    readonly headers: Record<string, string> = {}
  ) {
    super(`Request rejected with HTTP ${status}`);
    this.name = 'StreamableHttpRejection';
  }
}

export interface StreamableHttpHealthScope {
  request: IncomingMessage;
  requestId: string;
}

export interface StreamableHttpDependencies<Auth = AuthInfo> {
  /** Handle a dedicated host route before standard MCP routing. The host authenticates that route. */
  handleHostRoute?: (request: IncomingMessage, response: ServerResponse) => MaybePromise<boolean>;
  /**
   * The WWW-Authenticate value sent with the default 401, for example
   * `Bearer resource_metadata="<url>"`. Defaults to `Bearer`.
   */
  authChallenge?: (request: IncomingMessage) => string;
  /**
   * Return null to reject the request. Undefined means anonymous access.
   * Throw StreamableHttpRejection to choose the rejection response.
   */
  authenticate?: (request: IncomingMessage) => MaybePromise<Auth | null>;
  /**
   * Check the authenticated caller against the route and body before the MCP
   * server is built. Return a value to replace the caller, nothing to keep it,
   * or throw StreamableHttpRejection to reject. Other errors answer 403.
   */
  authorize?: (input: StreamableHttpAuthorizeInput<Auth>) => MaybePromise<Auth | void>;
  /** Serve MCP on these paths. Defaults to the single mcpPath. */
  isMcpPath?: (path: string) => boolean;
  /**
   * Handle a non-MCP route after authentication. Return false to answer 404.
   * Without this hook, non-MCP routes answer 404 before authentication.
   */
  handleAuthenticatedHostRoute?: (
    request: IncomingMessage,
    response: ServerResponse,
    auth: Auth | undefined
  ) => MaybePromise<boolean>;
  /** Run the MCP request inside host context, such as a per-caller Graph scope. */
  runRequest?: (scope: StreamableHttpRequestScope<Auth>, handle: () => Promise<void>) => Promise<void>;
  /**
   * In stateless mode, return the session ID to issue to the client on its
   * `initialize` request. This hook is called only for a POST whose body is an
   * MCP `initialize` request (alone or inside a JSON-RPC batch); the returned
   * ID is sent back in the `Mcp-Session-Id` response header. Every later POST
   * is handled statelessly even when it carries that ID: the hook is not
   * called, no session ID is enforced, and the request never answers
   * 400 "Server not initialized". The session is still disposed after each
   * request, so the ID is a host-side correlation value, not an MCP session
   * the server keeps. Return undefined to issue no session ID.
   */
  statelessSessionId?: (scope: StreamableHttpRequestScope<Auth>, body: unknown) => string | undefined;
  /** Observe a request failure that answered 500 or reset the response. */
  onError?: (error: unknown, request: IncomingMessage) => void;
  /** Recreate the server for each request instead of persisting MCP sessions. */
  stateless?: boolean;
  /** Build a server for the current session or stateless request. */
  createServer: (scope: StreamableHttpRequestScope<Auth>) => MaybePromise<Server>;
  /** Add application request context without coupling the transport to an app. */
  requestScope?: (
    input: StreamableHttpRequestScopeInput<Auth>
  ) => MaybePromise<Partial<StreamableHttpRequestScope<Auth>>>;
  /** Health is deliberately independent from MCP authentication and application routes. */
  health?: (scope: StreamableHttpHealthScope) => MaybePromise<unknown>;
  /**
   * Serve RFC 9728 Protected Resource Metadata before authentication and point
   * the 401 challenge at it. Build it with createMcpProtectedResourceConfig.
   */
  protectedResource?: McpProtectedResourceConfig | null;
  bodyLimitBytes?: number;
  mcpPath?: string;
  healthPath?: string;
}

export interface StreamableHttpHandler {
  handle(request: IncomingMessage, response: ServerResponse): Promise<void>;
  close(): Promise<void>;
  readonly activeSessionCount: number;
}

interface Session {
  id?: string;
  server: Server;
  transport: StreamableHTTPServerTransport;
  closed: boolean;
  serverCloseStarted: boolean;
  serverClosePromise?: Promise<void>;
}

class BodyLimitError extends Error {
  constructor() {
    super('Request body exceeds the configured limit');
    this.name = 'BodyLimitError';
  }
}

class InvalidJsonError extends Error {
  constructor() {
    super('Parse error: Invalid JSON');
    this.name = 'InvalidJsonError';
  }
}

function isInitializeBody(body: unknown): boolean {
  return Array.isArray(body) ? body.some((message) => isInitializeRequest(message)) : isInitializeRequest(body);
}

function jsonRpcError(code: number, message: string): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    error: { code, message },
    id: null
  };
}

function writeJson(
  response: ServerResponse,
  statusCode: number,
  body: unknown,
  headers: Record<string, string> = {}
): void {
  if (response.headersSent) return;
  response.statusCode = statusCode;
  response.setHeader('Content-Type', 'application/json');
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
  response.end(JSON.stringify(body));
}

function requestPath(request: IncomingMessage): string {
  try {
    return new URL(request.url ?? '/', 'http://localhost').pathname;
  } catch {
    return '/';
  }
}

function headerValue(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

async function readJsonBody(request: IncomingMessage, limitBytes: number): Promise<unknown> {
  const contentLengthHeader = headerValue(request, 'content-length');
  if (contentLengthHeader !== undefined) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > limitBytes) {
      request.resume();
      throw new BodyLimitError();
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      request.removeListener('data', onData);
      request.removeListener('end', onEnd);
      request.removeListener('error', onError);
      request.removeListener('aborted', onAborted);
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const onData = (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buffer.byteLength;
      if (totalBytes > limitBytes) {
        request.resume();
        finish(new BodyLimitError());
        return;
      }
      chunks.push(buffer);
    };
    const onEnd = () => finish();
    const onError = () => finish(new Error('Request body could not be read'));
    const onAborted = () => finish(new Error('Request was aborted'));
    request.on('data', onData);
    request.once('end', onEnd);
    request.once('error', onError);
    request.once('aborted', onAborted);
  });

  if (chunks.length === 0) throw new InvalidJsonError();
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new InvalidJsonError();
  }
}

function assignAuth(request: IncomingMessage, auth: unknown): IncomingMessage & { auth?: AuthInfo } {
  const authenticatedRequest = request as IncomingMessage & { auth?: AuthInfo };
  if (auth !== undefined) authenticatedRequest.auth = auth as AuthInfo;
  return authenticatedRequest;
}

export function createStreamableHttpHandler<Auth = AuthInfo>(
  dependencies: StreamableHttpDependencies<Auth>
): StreamableHttpHandler {
  const bodyLimitBytes = dependencies.bodyLimitBytes ?? DEFAULT_BODY_LIMIT_BYTES;
  const mcpPath = dependencies.mcpPath ?? DEFAULT_MCP_PATH;
  const healthPath = dependencies.healthPath ?? DEFAULT_HEALTH_PATH;
  const protectedResource = dependencies.protectedResource ?? null;
  const defaultChallenge = protectedResource ? mcpBearerChallenge(protectedResource) : 'Bearer';
  if (!Number.isInteger(bodyLimitBytes) || bodyLimitBytes <= 0) {
    throw new Error('bodyLimitBytes must be a positive integer');
  }

  const sessions = new Map<string, Session>();
  // Host hooks below run outside the request's try blocks. A throwing hook must
  // neither crash the listener nor stop the single response from being sent.
  const challenge = (request: IncomingMessage): string => {
    try {
      const value = dependencies.authChallenge?.(request);
      if (typeof value !== 'string' || value.length === 0) return defaultChallenge;
      validateHeaderValue('WWW-Authenticate', value);
      return value;
    } catch {
      return defaultChallenge;
    }
  };
  const reportError = (error: unknown, request: IncomingMessage): void => {
    try {
      dependencies.onError?.(error, request);
    } catch {
      // Reporting must never change the response.
    }
  };

  const closeServer = async (session: Session): Promise<void> => {
    if (session.serverClosePromise) return session.serverClosePromise;
    session.serverCloseStarted = true;
    session.serverClosePromise = session.server.close();
    await session.serverClosePromise;
  };

  const disposeSession = async (session: Session): Promise<void> => {
    if (session.id) sessions.delete(session.id);
    if (session.closed && session.serverCloseStarted) {
      await session.serverClosePromise;
      return;
    }
    session.closed = true;
    try {
      await session.transport.close();
    } finally {
      await closeServer(session);
    }
  };

  const createSession = async (scope: StreamableHttpRequestScope<Auth>, body: unknown): Promise<Session> => {
    const server = await dependencies.createServer(scope);
    let session!: Session;
    // Issue a host session ID only on initialize. Giving the SDK transport a
    // sessionIdGenerator turns on session validation, and a fresh stateless
    // transport would then reject every later request as uninitialized.
    const echoedSessionId = dependencies.stateless && isInitializeBody(body)
      ? dependencies.statelessSessionId?.(scope, body)
      : undefined;
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: dependencies.stateless
        ? (echoedSessionId ? () => echoedSessionId : undefined)
        : randomUUID,
      enableJsonResponse: true,
      onsessioninitialized: (id) => {
        if (dependencies.stateless) return;
        session.id = id;
        sessions.set(id, session);
      },
      onsessionclosed: (id) => {
        sessions.delete(id);
        session.closed = true;
      }
    });
    session = {
      server,
      transport,
      closed: false,
      serverCloseStarted: false
    };
    transport.onclose = () => {
      session.closed = true;
      if (session.id) sessions.delete(session.id);
      void closeServer(session).catch(() => undefined);
    };
    await server.connect(transport);
    return session;
  };

  const resolveScope = async (
    request: IncomingMessage,
    auth: Auth | undefined,
    sessionId: string | undefined,
    requestId: string,
    body: unknown
  ): Promise<StreamableHttpRequestScope<Auth>> => {
    const base: StreamableHttpRequestScope<Auth> = {
      requestId,
      method: request.method ?? 'GET',
      path: requestPath(request),
      ...(auth === undefined ? {} : { auth }),
      ...(sessionId === undefined ? {} : { sessionId })
    };
    const custom = await dependencies.requestScope?.({
      request,
      requestId,
      auth,
      sessionId,
      ...(body === undefined ? {} : { body })
    });
    return custom ? { ...base, ...custom } : base;
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const path = requestPath(request);
    const requestId = randomUUID();

    try {
      if (await dependencies.handleHostRoute?.(request, response)) return;
    } catch {
      if (response.destroyed || response.writableEnded) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      writeJson(response, 500, jsonRpcError(-32603, 'Internal server error'));
      return;
    }

    // Discovery metadata is public: it is served before authentication and never reads the request.
    if (protectedResource && handleMcpProtectedResourceMetadataRequest(request, response, protectedResource)) return;

    if (path === healthPath && request.method === 'GET') {
      try {
        const result = await dependencies.health?.({ request, requestId });
        writeJson(response, 200, result ?? { status: 'ok' });
      } catch {
        writeJson(response, 503, { status: 'unavailable' });
      }
      return;
    }

    let isMcpRoute: boolean;
    try {
      isMcpRoute = dependencies.isMcpPath ? dependencies.isMcpPath(path) === true : path === mcpPath;
    } catch (error) {
      reportError(error, request);
      writeJson(response, 500, jsonRpcError(-32603, 'Internal server error'));
      return;
    }
    if (!isMcpRoute && !dependencies.handleAuthenticatedHostRoute) {
      writeJson(response, 404, { error: 'Not Found' });
      return;
    }
    // With authentication injected, an unauthenticated caller gets 401 and the
    // challenge on every MCP method, including GET, so OAuth clients can start
    // sign-in. Without it, the method checks below answer as before.
    let auth: Auth | undefined;
    if (dependencies.authenticate) {
      try {
        const authenticated = await dependencies.authenticate(request);
        if (authenticated === null) {
          writeJson(response, 401, jsonRpcError(-32000, 'Unauthorized'), { 'WWW-Authenticate': challenge(request) });
          return;
        }
        auth = authenticated;
      } catch (error) {
        if (error instanceof StreamableHttpRejection) {
          writeJson(response, error.status, error.body, error.headers);
          return;
        }
        writeJson(response, 401, jsonRpcError(-32000, 'Unauthorized'), { 'WWW-Authenticate': challenge(request) });
        return;
      }
    }

    if (isMcpRoute && request.method === 'GET') {
      writeJson(response, 405, jsonRpcError(-32000, 'GET is not supported'), { Allow: 'POST, DELETE' });
      return;
    }
    if (isMcpRoute && request.method !== 'POST' && request.method !== 'DELETE') {
      writeJson(response, 405, jsonRpcError(-32000, 'Method not allowed'), { Allow: 'POST, DELETE' });
      return;
    }

    if (!isMcpRoute) {
      try {
        if (await dependencies.handleAuthenticatedHostRoute?.(request, response, auth)) return;
      } catch (error) {
        reportError(error, request);
        if (response.headersSent) {
          if (!response.writableEnded) response.destroy();
          return;
        }
        writeJson(response, 500, jsonRpcError(-32603, 'Internal server error'));
        return;
      }
      writeJson(response, 404, { error: 'Not Found' });
      return;
    }

    const sessionId = dependencies.stateless ? undefined : headerValue(request, 'mcp-session-id');
    let session = sessionId ? sessions.get(sessionId) : undefined;
    if (sessionId && !session) {
      writeJson(response, 404, jsonRpcError(-32001, 'Session not found'));
      return;
    }

    try {
      const body = request.method === 'POST' ? await readJsonBody(request, bodyLimitBytes) : undefined;
      if (dependencies.authorize) {
        try {
          const authorized = await dependencies.authorize({ request, path, auth, body });
          if (authorized !== undefined) auth = authorized;
        } catch (error) {
          if (error instanceof StreamableHttpRejection) throw error;
          writeJson(response, 403, jsonRpcError(-32000, 'Forbidden'));
          return;
        }
      }
      const scope = await resolveScope(request, auth, sessionId, requestId, body);
      const activeSession = session ?? await createSession(scope, body);
      session = activeSession;

      let aborted = false;
      const onClose = () => {
        if (!response.writableFinished) {
          aborted = true;
          if (session) void disposeSession(session).catch(() => undefined);
        }
      };
      response.once('close', onClose);
      const handleRequest = () => activeSession.transport.handleRequest(assignAuth(request, auth), response, body);
      try {
        await (dependencies.runRequest ? dependencies.runRequest(scope, handleRequest) : handleRequest());
      } finally {
        response.removeListener('close', onClose);
        // Initialized sessions remain available for subsequent requests.
        const persistent = !dependencies.stateless && (activeSession.transport.sessionId || sessionId);
        if (!persistent && !aborted) await disposeSession(activeSession);
      }
    } catch (error) {
      if (error instanceof StreamableHttpRejection) {
        if (!response.headersSent) {
          writeJson(response, error.status, error.body, error.headers);
          return;
        }
      }
      if (response.headersSent) {
        reportError(error, request);
        if (!response.writableEnded) response.destroy();
        return;
      }
      if (error instanceof BodyLimitError) {
        writeJson(response, 413, jsonRpcError(-32013, error.message));
        return;
      }
      if (error instanceof InvalidJsonError) {
        writeJson(response, 400, jsonRpcError(-32700, error.message));
        return;
      }
      reportError(error, request);
      writeJson(response, 500, jsonRpcError(-32603, 'Internal server error'));
    }
  };

  return {
    handle,
    close: async () => {
      await Promise.all([...sessions.values()].map((session) => disposeSession(session)));
      sessions.clear();
    },
    get activeSessionCount() {
      return sessions.size;
    }
  };
}

export function createStreamableHttpServer<Auth = AuthInfo>(
  dependencies: StreamableHttpDependencies<Auth>
): HttpServer {
  const handler = createStreamableHttpHandler(dependencies);
  const server = createHttpServer((request, response) => {
    handler.handle(request, response).catch(() => {
      // Last resort: answer once if nothing was sent, otherwise close the response.
      if (response.headersSent) {
        if (!response.writableEnded) response.destroy();
        return;
      }
      writeJson(response, 500, jsonRpcError(-32603, 'Internal server error'));
    });
  });
  server.once('close', () => {
    void handler.close().catch(() => undefined);
  });
  return server;
}
