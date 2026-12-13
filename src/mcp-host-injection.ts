/**
 * Host injection points for the OSS MCP server.
 *
 * An embedding host (for example an organization product) supplies three
 * things through these contracts instead of forking the server:
 *
 * 1. Authentication: the caller resolved by the transport and an optional
 *    per-call authorization check.
 * 2. Organization tools: additional MCP tools listed and dispatched for the
 *    authenticated caller.
 * 3. Graph scope: the organization or tenant scope a tool call reads from.
 *
 * Every injection point is optional. Without injection the server behaves as
 * the local-first, single-owner OSS server: anonymous caller, built-in tools
 * only, and the local owner scope.
 */
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import type { McpToolProfile } from './tools/mcp-tool-profile.js';
import type { McpToolSchemaProfile } from './mcp-tool-schema-portability.js';

type MaybePromise<T> = T | Promise<T>;

/** The scope every call uses when the host injects no Graph scope resolver. */
export interface LocalGraphScope {
  readonly kind: 'local_owner';
}

export const LOCAL_GRAPH_SCOPE: LocalGraphScope = Object.freeze({ kind: 'local_owner' });

/** Authentication injected by the host for one server instance. */
export interface BrainbaseServerAuth<Auth> {
  /** The caller the transport authenticated. The server never re-verifies it. */
  principal: Auth;
  /**
   * Called before any scope resolution or dispatch, for listed and unknown
   * tool names alike. Throw to deny the call.
   */
  authorizeToolCall?(input: { name: string; args: Record<string, unknown>; auth: Auth }): MaybePromise<void>;
}

export interface BrainbaseToolCallContext<Auth, GraphScope> {
  auth: Auth | undefined;
  /** The resolved scope, or LOCAL_GRAPH_SCOPE when the host injects no resolver. */
  graphScope: GraphScope | LocalGraphScope;
  toolProfile: McpToolProfile | null;
  schemaProfile: McpToolSchemaProfile;
}

export type BrainbaseToolListContext<Auth> = Omit<BrainbaseToolCallContext<Auth, never>, 'graphScope'>;

/** Additional MCP tools selected and served by the host. */
export interface BrainbaseOrganizationTools<Auth, GraphScope> {
  /**
   * Whether the built-in OSS tools stay listed and callable next to the host's
   * tools. Defaults to 'include'. A host tool with a built-in tool's name
   * replaces the built-in tool.
   */
  coreTools?: 'include' | 'exclude';
  /** Tools visible to this caller. Called on every tools/list request. */
  list(context: BrainbaseToolListContext<Auth>): MaybePromise<readonly Tool[]>;
  /**
   * Called for every tool call after authorization and scope resolution.
   * Return undefined to let the built-in dispatch handle the name.
   */
  call(name: string, args: Record<string, unknown>, context: BrainbaseToolCallContext<Auth, GraphScope>): MaybePromise<CallToolResult | undefined>;
}

/** Organization or tenant scope resolution for each tool call. */
export interface BrainbaseGraphScopeResolver<Auth, GraphScope> {
  /** Throw to deny a call whose requested scope the caller may not read. */
  resolve(input: { name: string; args: Record<string, unknown>; auth: Auth | undefined }): MaybePromise<GraphScope>;
  /** Run the dispatch inside the scope, for example in an AsyncLocalStorage context. */
  run?<T>(scope: GraphScope, dispatch: () => Promise<T>): Promise<T>;
}

export interface BrainbaseHostInjection<Auth = unknown, GraphScope = LocalGraphScope> {
  /** Server name and version reported to MCP clients. */
  serverInfo?: { name: string; version: string };
  auth?: BrainbaseServerAuth<Auth>;
  organizationTools?: BrainbaseOrganizationTools<Auth, GraphScope>;
  graphScope?: BrainbaseGraphScopeResolver<Auth, GraphScope>;
  /**
   * Convert a denial or dispatch failure into a tool result. Return undefined
   * to use the default `Error: <message>` result.
   */
  toolErrorResult?(error: unknown, input: { name: string; auth: Auth | undefined }): CallToolResult | undefined;
}

export function hasHostInjection(options: BrainbaseHostInjection<unknown, unknown>): boolean {
  return Boolean(options.auth || options.organizationTools || options.graphScope || options.toolErrorResult);
}

export function defaultToolErrorResult(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return { isError: true, content: [{ type: 'text', text: `Error: ${message}` }] };
}
