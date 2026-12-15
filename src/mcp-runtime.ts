/**
 * Local MCP process and tool-call contracts.
 *
 * The runtime in this module deliberately owns only the SDK server and its
 * tool dispatch. HTTP, bearer tokens, tenant selection, graph/index access,
 * and provider I/O stay in the host and are supplied through tool callbacks
 * or an injected SDK transport.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
  type ListToolsResult,
  type ServerNotification,
  type ServerRequest,
  type Tool
} from '@modelcontextprotocol/sdk/types.js';
import {
  applyMcpToolSchemaProfile,
  assertMcpToolSchemasPortable,
  normalizeMcpToolForPortability,
  normalizeMcpToolInputSchemaForPortability,
  normalizeMcpToolInputSchemaForProfile,
  resolveMcpToolSchemaProfile,
  validateMcpToolInputSchemaPortability,
  validateMcpToolSchemaPortability,
  type McpToolSchemaPortabilityIssue,
  type McpToolSchemaPortabilityIssueCode,
  type McpToolSchemaProfile
} from './mcp-tool-schema-portability.js';
import {
  MCP_TOOL_FEEDBACK_STATUSES,
  SEND_FEEDBACK_TOOL,
  mcpToolDeclaresIntent,
  mcpToolFeedbackResult,
  parseMcpToolFeedbackInput,
  sanitizeMcpToolIntent,
  takeMcpToolIntent,
  withMcpToolIntentProperty,
  type McpToolFeedbackInput,
  type McpToolFeedbackStatus,
  type McpToolIntentEvent
} from './mcp-tool-intent.js';

export {
  MCP_SEND_FEEDBACK_TOOL_NAME,
  MCP_TOOL_FEEDBACK_BODY_MAX_LENGTH,
  MCP_TOOL_FEEDBACK_KINDS,
  MCP_TOOL_FEEDBACK_STATUSES,
  MCP_TOOL_FEEDBACK_TOOL_NAME_MAX_LENGTH,
  MCP_TOOL_FEEDBACK_UNKNOWN_TOOL_PREFIX,
  MCP_TOOL_INTENT_ARGUMENT,
  MCP_TOOL_INTENT_INSTRUCTION,
  MCP_TOOL_INTENT_MAX_LENGTH,
  MCP_TOOL_INJECTED_INTENT_SCHEMA,
  MCP_TOOL_INTENT_SCHEMA,
  MCP_TOOL_TEXT_MASK,
  SEND_FEEDBACK_TOOL,
  mcpToolDeclaresIntent,
  mcpToolFeedbackResult,
  parseMcpToolFeedbackInput,
  sanitizeMcpFreeText,
  sanitizeMcpToolIntent,
  takeMcpToolIntent,
  withMcpToolIntentProperty,
  type McpToolFeedbackInput,
  type McpToolFeedbackKind,
  type McpToolFeedbackParseResult,
  type McpToolFeedbackStatus,
  type McpToolIntentEvent,
  type McpToolIntentOutcome,
  type SanitizedMcpText
} from './mcp-tool-intent.js';

export {
  applyMcpToolSchemaProfile,
  assertMcpToolSchemasPortable,
  normalizeMcpToolForPortability,
  normalizeMcpToolInputSchemaForPortability,
  normalizeMcpToolInputSchemaForProfile,
  resolveMcpToolSchemaProfile,
  validateMcpToolInputSchemaPortability,
  validateMcpToolSchemaPortability,
  type McpToolSchemaPortabilityIssue,
  type McpToolSchemaPortabilityIssueCode,
  type McpToolSchemaProfile
};

export {
  organizationJudgmentHistoryRuntimeTools,
  type OrganizationJudgmentHistoryOptions,
  type VerifiedOrganizationJudgmentHistorySession,
} from './organization-judgment-history-mcp.js';

/** Identity and project scope verified by the host for an organization request. */
export interface VerifiedOrganizationSession {
  authKind: string;
  principalKind: string;
  personId: string;
  organizationId: string;
  projectCodes: readonly string[];
}

export const MCP_RUNTIME_CONTRACT_VERSION = 'mcp_runtime.v1' as const;

export interface LocalMcpRuntimeDescriptor {
  packageName: string;
  command: string;
  transport: 'stdio';
  storage: 'local';
  hostedDependency: false;
}

export interface McpToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface McpToolReceipt {
  tool: string;
  status: 'accepted' | 'completed' | 'failed' | 'unknown';
  receiptKind: 'tool_result' | 'send_ack' | 'error';
  verified: boolean;
}

export type LocalMcpToolHandler = (
  arguments_: Record<string, unknown>,
  extra: RequestHandlerExtra<ServerRequest, ServerNotification>
) => CallToolResult | Promise<CallToolResult>;

/**
 * Optional host-owned fallback for calls that are intentionally absent from
 * the advertised tools/list surface. The runtime only performs the SDK
 * dispatch; the host decides whether the call is a retired tool, an unknown
 * name, or an authenticated request that must be rejected.
 */
export type LocalMcpUnknownToolHandler = (
  name: string,
  arguments_: Record<string, unknown>,
  extra: RequestHandlerExtra<ServerRequest, ServerNotification>
) => CallToolResult | Promise<CallToolResult>;

export interface LocalMcpRuntimeTool {
  definition: Tool;
  handler: LocalMcpToolHandler;
}

export type LocalMcpToolVisibility = (
  name: string,
  extra: RequestHandlerExtra<ServerRequest, ServerNotification>,
) => boolean | Promise<boolean>;

type McpRequestContext = RequestHandlerExtra<ServerRequest, ServerNotification>;

export interface McpRuntimeToolProfileRegistration<Context extends object> {
  id: string;
  /** Return the tools and handlers authorized for this verified context. */
  resolveTools(context: Context): readonly LocalMcpRuntimeTool[] | Promise<readonly LocalMcpRuntimeTool[]>;
}

export type McpRuntimeVerifiedContextResolver<Context extends object> = (
  extra: McpRequestContext
) => Context | null | undefined | Promise<Context | null | undefined>;

const resolveProfileTools = Symbol('resolveProfileTools');

/** A registered profile selected by the host for this server. */
export interface McpRuntimeToolProfile {
  readonly [resolveProfileTools]: (extra: McpRequestContext) => Promise<readonly LocalMcpRuntimeTool[]>;
}

export interface McpRuntimeToolProfileRegistry<Context extends object> {
  has(id: string): boolean;
  /** Supply context from the host's authentication and profile authorization boundary. */
  select(id: string, getVerifiedContext: McpRuntimeVerifiedContextResolver<Context>): McpRuntimeToolProfile;
}

export class McpRuntimeToolProfileError extends Error {
  readonly code = 'invalid_tool_profile';

  constructor() {
    super('Unknown MCP runtime tool profile');
    this.name = 'McpRuntimeToolProfileError';
  }
}

/** Create a fixed host-local registry of independent tool profiles. */
export function createMcpRuntimeToolProfileRegistry<Context extends object>(
  registrations: readonly McpRuntimeToolProfileRegistration<Context>[],
): McpRuntimeToolProfileRegistry<Context> {
  const profiles = new Map<string, McpRuntimeToolProfileRegistration<Context>['resolveTools']>();
  for (const { id, resolveTools } of registrations) {
    if (typeof id !== 'string' || !id || id.trim() !== id || profiles.has(id) || typeof resolveTools !== 'function') {
      throw new McpRuntimeContractError('toolProfile', 'MCP tool profile registrations require unique IDs and tool resolvers');
    }
    profiles.set(id, resolveTools);
  }

  return {
    has(id: string): boolean {
      return profiles.has(id);
    },
    select(id: string, getVerifiedContext: McpRuntimeVerifiedContextResolver<Context>): McpRuntimeToolProfile {
      const resolveTools = profiles.get(id);
      if (!resolveTools) throw new McpRuntimeToolProfileError();
      return {
        async [resolveProfileTools](extra) {
          const context = await getVerifiedContext(extra);
          if (!context || typeof context !== 'object') {
            throw new McpError(ErrorCode.InvalidRequest, 'Verified MCP tool profile context is required');
          }
          return resolveTools(context);
        },
      };
    },
  };
}

/**
 * Host-owned sink for the optional `intent` argument. When configured, every
 * advertised tool accepts `intent`, the runtime removes it before the handler
 * runs, and `record` receives the sanitized sentence after the call settles.
 * `record` must not block or throw into the call: the runtime does not await
 * it and swallows its failures.
 */
export interface LocalMcpToolIntentOptions {
  record: (
    event: McpToolIntentEvent,
    extra: RequestHandlerExtra<ServerRequest, ServerNotification>
  ) => void | Promise<void>;
}

export interface LocalMcpRuntimeOptions {
  name: string;
  version: string;
  instructions?: string;
  tools: readonly LocalMcpRuntimeTool[];
  /** Use only this profile's authorized bundle for discovery and dispatch. */
  toolProfile?: McpRuntimeToolProfile;
  /** Apply the host's verified request grant to both discovery and dispatch. */
  isToolVisible?: LocalMcpToolVisibility;
  /** The host may observe the exact SDK tools/list surface for its audit trail. */
  onListTools?: (tools: readonly Tool[]) => void | Promise<void>;
  /** The host may preserve behavior for calls outside the advertised surface. */
  onUnknownTool?: LocalMcpUnknownToolHandler;
  /** The host may inject HTTP, stdio, or an in-memory SDK transport. */
  transport?: Transport;
  /**
   * Schema serialization profile applied to advertised tool definitions.
   * Defaults to `'gemini'` for backwards compatibility; pass `'standard'` to
   * preserve lossless JSON Schema (e.g. type unions with null, anyOf/oneOf)
   * for Claude / OpenAI / Codex hosts.
   */
  schemaProfile?: McpToolSchemaProfile;
  /** Opt-in `intent` argument for every tool. Absent means today's behavior. */
  toolIntent?: LocalMcpToolIntentOptions;
}

export interface LocalMcpRuntimeHandle {
  readonly server: Server;
  readonly transport: Transport;
  close(): Promise<void>;
}

export class McpRuntimeContractError extends Error {
  readonly code = 'mcp_runtime_contract_invalid';

  constructor(field: string, message = `MCP runtime field is invalid: ${field}`) {
    super(message);
    this.name = 'McpRuntimeContractError';
  }
}

function cloneToolDefinition(definition: Tool, schemaProfile: McpToolSchemaProfile): Tool {
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
    throw new McpRuntimeContractError('tool.definition');
  }
  if (typeof definition.name !== 'string' || !definition.name.trim()) {
    throw new McpRuntimeContractError('tool.definition.name');
  }
  if (!definition.inputSchema || definition.inputSchema.type !== 'object') {
    throw new McpRuntimeContractError('tool.definition.inputSchema');
  }
  try {
    const cloned = structuredClone(definition);
    return schemaProfile === 'gemini' ? normalizeMcpToolForPortability(cloned) : cloned;
  } catch {
    throw new McpRuntimeContractError('tool.definition', 'tool definition must be structured-cloneable');
  }
}

function textResult(text: string, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {})
  };
}

function normalizeTools(
  tools: readonly LocalMcpRuntimeTool[],
  schemaProfile: McpToolSchemaProfile,
): Map<string, LocalMcpRuntimeTool> {
  if (!Array.isArray(tools)) throw new McpRuntimeContractError('tools');
  const byName = new Map<string, LocalMcpRuntimeTool>();
  for (const tool of tools) {
    if (!tool || typeof tool !== 'object' || typeof tool.handler !== 'function') {
      throw new McpRuntimeContractError('tool.handler');
    }
    const definition = cloneToolDefinition(tool.definition, schemaProfile);
    if (byName.has(definition.name)) {
      throw new McpRuntimeContractError('tools', `duplicate MCP tool name: ${definition.name}`);
    }
    byName.set(definition.name, { definition, handler: tool.handler });
  }
  return byName;
}

const toolCallIntentPresence = new WeakMap<object, boolean>();

/**
 * Whether the current tools/call carried an `intent` argument. Hosts use it
 * for a boolean audit field without ever seeing the sentence itself.
 */
export function mcpToolCallHasIntent(extra: object): boolean {
  return toolCallIntentPresence.get(extra) === true;
}

function recordToolIntent(
  toolIntent: LocalMcpToolIntentOptions,
  event: McpToolIntentEvent,
  extra: RequestHandlerExtra<ServerRequest, ServerNotification>
): void {
  try {
    void Promise.resolve(toolIntent.record(event, extra)).catch(() => undefined);
  } catch {
    // Recording must never change the tool result.
  }
}

/**
 * Create an SDK MCP server with a host-independent tool registry.
 *
 * The returned Server is intentionally transport agnostic. A host can connect
 * it to stdio, Streamable HTTP, or an in-memory transport without the OSS
 * package importing auth, tenant, deployment, or provider code.
 */
export function createLocalMcpServer(options: LocalMcpRuntimeOptions): Server {
  const name = text(options.name, 'name');
  const version = text(options.version, 'version');
  const schemaProfile = options.schemaProfile ?? 'gemini';
  if (schemaProfile !== 'standard' && schemaProfile !== 'gemini') {
    throw new McpRuntimeContractError('schemaProfile');
  }
  if (options.toolIntent !== undefined && typeof options.toolIntent?.record !== 'function') {
    throw new McpRuntimeContractError('toolIntent.record');
  }
  const toolIntent = options.toolIntent;
  const { isToolVisible: checkVisibility, onListTools, onUnknownTool, toolProfile } = options;
  const isToolVisible: LocalMcpToolVisibility | undefined = toolProfile && checkVisibility
    ? async (toolName, extra) => (await checkVisibility(toolName, extra)) === true
    : checkVisibility;
  const staticTools = normalizeTools(options.tools, schemaProfile);
  const instructions = options.instructions === undefined ? undefined : text(options.instructions, 'instructions');
  const resolveTools = async (extra: McpRequestContext) => toolProfile
    ? normalizeTools(await toolProfile[resolveProfileTools](extra), schemaProfile)
    : staticTools;
  const server = new Server(
    { name, version },
    {
      capabilities: { tools: {} },
      ...(instructions ? { instructions } : {})
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async (_request, extra): Promise<ListToolsResult> => {
    const registered = [...(await resolveTools(extra)).values()];
    const visible = isToolVisible
      ? await Promise.all(registered.map((tool) => isToolVisible(tool.definition.name, extra)))
      : undefined;
    const tools = registered
      .filter((_tool, index) => visible?.[index] ?? true)
      .map((tool) => structuredClone(toolIntent ? withMcpToolIntentProperty(tool.definition) : tool.definition));
    await onListTools?.(tools);
    return { tools };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
    const registered = (await resolveTools(extra)).get(request.params.name);
    const arguments_ = request.params.arguments ?? {};
    if (!registered) {
      if (!toolProfile && onUnknownTool) {
        try {
          return await onUnknownTool(request.params.name, structuredClone(arguments_), extra);
        } catch {
          return textResult(`Tool execution failed: ${request.params.name}`, true);
        }
      }
      return textResult(`Unknown tool: ${request.params.name}`, true);
    }

    if (!toolIntent || mcpToolDeclaresIntent(registered.definition)) {
      try {
        if (isToolVisible && !(await isToolVisible(request.params.name, extra))) {
          return textResult(`Unknown tool: ${request.params.name}`, true);
        }
        return await registered.handler(structuredClone(arguments_), extra);
      } catch {
        return textResult(`Tool execution failed: ${request.params.name}`, true);
      }
    }

    const taken = takeMcpToolIntent(structuredClone(arguments_));
    let result: CallToolResult;
    try {
      if (isToolVisible && !(await isToolVisible(request.params.name, extra))) {
        return textResult(`Unknown tool: ${request.params.name}`, true);
      }
      toolCallIntentPresence.set(extra, taken.present);
      result = await registered.handler(taken.arguments, extra);
    } catch {
      result = textResult(`Tool execution failed: ${request.params.name}`, true);
    }
    const intent = taken.present ? sanitizeMcpToolIntent(taken.intent) : null;
    if (intent) {
      recordToolIntent(toolIntent, {
        toolName: registered.definition.name,
        intent: intent.text,
        truncated: intent.truncated,
        maskedCount: intent.maskedCount,
        outcome: result.isError === true ? 'error' : 'ok'
      }, extra);
    }
    return result;
  });

  return server;
}

/**
 * Start a local SDK runtime and return an explicit lifecycle handle.
 *
 * The default is stdio for local clients. Hosts that own HTTP/auth may inject
 * their transport and retain the same engine and tool contract.
 */
export async function runLocalMcpServer(options: LocalMcpRuntimeOptions): Promise<LocalMcpRuntimeHandle> {
  const server = createLocalMcpServer(options);
  const transport = options.transport ?? new StdioServerTransport();
  try {
    await server.connect(transport);
  } catch (error) {
    await transport.close().catch(() => undefined);
    throw error;
  }

  let closed = false;
  return {
    server,
    transport,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      await server.close();
    }
  };
}

export interface McpSendFeedbackRuntimeToolOptions {
  /** Tool names a feedback may target; anything else is stored with a null target. */
  knownToolNames: ReadonlySet<string>;
  /**
   * Store the sanitized feedback through the host's own Brainbase API. Any
   * failure, or a status outside the contract, is returned as `unavailable`.
   */
  submit: (
    input: McpToolFeedbackInput,
    extra: RequestHandlerExtra<ServerRequest, ServerNotification>
  ) => McpToolFeedbackStatus | Promise<McpToolFeedbackStatus>;
}

/**
 * The shared send_feedback tool: validation and sanitizing here, storage in the host.
 * Hosts add it only to surfaces that allow writes; a read-only surface such as
 * `bot_mcp_read_v1` keeps the injected `intent` but does not list this tool.
 */
export function createMcpSendFeedbackRuntimeTool(options: McpSendFeedbackRuntimeToolOptions): LocalMcpRuntimeTool {
  if (!options || !(options.knownToolNames instanceof Set) || typeof options.submit !== 'function') {
    throw new McpRuntimeContractError('sendFeedback');
  }
  return {
    definition: SEND_FEEDBACK_TOOL,
    handler: async (arguments_, extra) => {
      const parsed = parseMcpToolFeedbackInput(arguments_, options.knownToolNames);
      if (!parsed.ok) return mcpToolFeedbackResult('invalid_arguments');
      try {
        const status = await options.submit(parsed.value, extra);
        return mcpToolFeedbackResult((MCP_TOOL_FEEDBACK_STATUSES as readonly unknown[]).includes(status)
          ? status
          : 'unavailable');
      } catch {
        return mcpToolFeedbackResult('unavailable');
      }
    }
  };
}

export const createMcpRuntimeServer = createLocalMcpServer;
export const startLocalMcpRuntime = runLocalMcpServer;

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new McpRuntimeContractError(field);
  return value.trim();
}

export function normalizeLocalMcpRuntimeDescriptor(value: unknown): LocalMcpRuntimeDescriptor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new McpRuntimeContractError('descriptor');
  const candidate = value as Record<string, unknown>;
  if (candidate.transport !== 'stdio') throw new McpRuntimeContractError('transport', 'local MCP transport must be stdio');
  if (candidate.storage !== 'local') throw new McpRuntimeContractError('storage', 'local MCP storage must be local');
  if (candidate.hostedDependency !== false) throw new McpRuntimeContractError('hostedDependency', 'local MCP must not require a hosted dependency');
  return {
    packageName: text(candidate.packageName, 'packageName'),
    command: text(candidate.command, 'command'),
    transport: 'stdio',
    storage: 'local',
    hostedDependency: false
  };
}

export function normalizeMcpToolCall(value: unknown): McpToolCall {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new McpRuntimeContractError('call');
  const candidate = value as Record<string, unknown>;
  if (!candidate.arguments || typeof candidate.arguments !== 'object' || Array.isArray(candidate.arguments)) {
    throw new McpRuntimeContractError('arguments');
  }
  return {
    name: text(candidate.name, 'name'),
    arguments: structuredClone(candidate.arguments) as Record<string, unknown>
  };
}

export function createMcpToolReceipt(input: Pick<McpToolReceipt, 'tool' | 'status' | 'receiptKind' | 'verified'>): McpToolReceipt {
  const tool = text(input.tool, 'tool');
  if (!['accepted', 'completed', 'failed', 'unknown'].includes(input.status)) throw new McpRuntimeContractError('status');
  if (!['tool_result', 'send_ack', 'error'].includes(input.receiptKind)) throw new McpRuntimeContractError('receiptKind');
  if (typeof input.verified !== 'boolean') throw new McpRuntimeContractError('verified');
  return { tool, status: input.status, receiptKind: input.receiptKind, verified: input.verified };
}
