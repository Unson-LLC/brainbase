/**
 * Optional `intent` argument and the `send_feedback` tool contract.
 *
 * Every tool served through `createLocalMcpServer` may receive one short
 * sentence on what the calling agent is trying to do. The runtime removes it
 * before the tool handler runs, so the tool result never depends on it. This
 * module only owns the schema, the sanitizer, and the feedback tool contract:
 * storage, principals, tenants, and rate limits stay in the host.
 *
 * State of one tools/call with `toolIntent` configured:
 *
 *   received --(tool unknown)--> onUnknownTool (no intent record)
 *   received --(tool declares its own intent)--> handler(args unchanged) (no intent record)
 *   received --(intent stripped)--> handler --(result)--> outcome ok|error
 *     outcome --(sanitized intent present)--> record (fire and forget, failure swallowed)
 *     outcome --(intent absent, not a string, or empty after sanitizing)--> done
 *
 * Nothing in this module performs network I/O.
 */
import { createHash } from 'node:crypto';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';

export const MCP_TOOL_INTENT_ARGUMENT = 'intent' as const;
export const MCP_TOOL_INTENT_MAX_LENGTH = 200;
export const MCP_TOOL_FEEDBACK_BODY_MAX_LENGTH = 2000;
export const MCP_TOOL_FEEDBACK_TOOL_NAME_MAX_LENGTH = 128;
export const MCP_TOOL_TEXT_MASK = '[masked]';

/** The intent argument as send_feedback declares it (with its 200 code point limit). */
export const MCP_TOOL_INTENT_SCHEMA = Object.freeze({
  type: 'string',
  maxLength: MCP_TOOL_INTENT_MAX_LENGTH
} as const);

/**
 * The fragment injected into every tool by `createLocalMcpServer`. It carries
 * no maxLength: on a small read-only surface (`bot_mcp_read_v1`, 7 tools) the
 * keyword alone takes the tools/list growth from about 5% to 9%. The 200
 * code point limit is still enforced when the sentence is sanitized.
 */
export const MCP_TOOL_INJECTED_INTENT_SCHEMA = Object.freeze({ type: 'string' } as const);

/** The single sentence a host appends to its server instructions. */
export const MCP_TOOL_INTENT_INSTRUCTION =
  'Every tool accepts optional "intent": one short sentence on what you are trying to do. '
  + 'Use send_feedback when a tool is confusing, broken, or missing.';

export interface SanitizedMcpText {
  text: string;
  truncated: boolean;
  maskedCount: number;
}

/** Upper bound of raw input inspected; longer input is cut before masking to bound regex cost. */
const RAW_INPUT_LIMIT_FACTOR = 4;

/*
 * Longest and most specific first. Every pattern replaces the whole match
 * with MCP_TOOL_TEXT_MASK, except the URL pattern which keeps host and path.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN[^]*?(?:-----END[^-]*-----|$)/g,
  /\bBearer\s+[^\s]+/gi,
  /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g,
  /\b(?:bbsvc_|bb_mcp_|github_pat_|gh[pousr]_|xox[abpr]-|sk-)[A-Za-z0-9_-]+/g,
  /\bAKIA[0-9A-Z]{12,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g
];
const URL_QUERY_PATTERN = /\b(https?:\/\/[^\s?#]+)[?#][^\s]*/gi;
const PERSONAL_PATTERNS: readonly RegExp[] = [
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  /[A-Za-z0-9_-]{32,}/g,
  // 12 or more digits, optionally separated by single spaces or hyphens (cards, accounts, My Number).
  /(?<![0-9])[0-9](?:[ -]?[0-9]){11,}(?![0-9])/g,
  // Domestic phone numbers written without separators.
  /(?<![0-9])0[0-9]{9,10}(?![0-9])/g
];
// Phone numbers written with separators: accepted only when the digits count is 10-11 (13 with a country code).
const SEPARATED_PHONE_CANDIDATE = /(?<![0-9+])\+?[0-9](?:[0-9]|[ -](?=[0-9])){8,16}(?![0-9])/g;

function isSeparatedPhoneNumber(candidate: string): boolean {
  if (!/[ -]/.test(candidate)) return false;
  const digits = candidate.replace(/[^0-9]/g, '').length;
  return candidate.startsWith('+') ? digits >= 10 && digits <= 13 : digits >= 10 && digits <= 11;
}

function codePoints(value: string): string[] {
  return Array.from(value);
}

/**
 * Normalize, mask, and cut one free-text value before it is stored.
 *
 * Returns null when the value is not a string or is empty after sanitizing.
 * Masking runs before the cut so a secret split by the length limit cannot
 * escape a pattern; a cut that lands inside the mask marker exposes nothing.
 */
export function sanitizeMcpFreeText(value: unknown, maxLength: number): SanitizedMcpText | null {
  if (typeof value !== 'string') return null;
  if (!Number.isInteger(maxLength) || maxLength < 1) throw new RangeError('maxLength must be a positive integer');
  let rawTruncated = false;
  let text = value;
  const rawLimit = maxLength * RAW_INPUT_LIMIT_FACTOR;
  if (text.length > rawLimit * 2) {
    text = text.slice(0, rawLimit * 2);
    rawTruncated = true;
  }
  // eslint-disable-next-line no-control-regex
  text = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  const rawPoints = codePoints(text);
  if (rawPoints.length > rawLimit) {
    text = rawPoints.slice(0, rawLimit).join('');
    rawTruncated = true;
  }

  let maskedCount = 0;
  const mask = (pattern: RegExp): void => {
    text = text.replace(pattern, () => {
      maskedCount += 1;
      return MCP_TOOL_TEXT_MASK;
    });
  };
  for (const pattern of SECRET_PATTERNS) mask(pattern);
  text = text.replace(URL_QUERY_PATTERN, (_match, base: string) => {
    maskedCount += 1;
    return `${base}?${MCP_TOOL_TEXT_MASK}`;
  });
  for (const pattern of PERSONAL_PATTERNS) mask(pattern);
  text = text.replace(SEPARATED_PHONE_CANDIDATE, (candidate) => {
    if (!isSeparatedPhoneNumber(candidate)) return candidate;
    maskedCount += 1;
    return MCP_TOOL_TEXT_MASK;
  });

  const points = codePoints(text);
  let truncated = rawTruncated;
  if (points.length > maxLength) {
    text = points.slice(0, maxLength).join('').trimEnd();
    truncated = true;
  }
  if (!text) return null;
  return { text, truncated, maskedCount };
}

export function sanitizeMcpToolIntent(value: unknown): SanitizedMcpText | null {
  return sanitizeMcpFreeText(value, MCP_TOOL_INTENT_MAX_LENGTH);
}

function inputSchemaProperties(definition: Tool): Record<string, unknown> | undefined {
  const properties = (definition.inputSchema as { properties?: unknown }).properties;
  return properties && typeof properties === 'object' && !Array.isArray(properties)
    ? properties as Record<string, unknown>
    : undefined;
}

/** True when the tool already declares its own `intent` argument; such a tool is left untouched. */
export function mcpToolDeclaresIntent(definition: Tool): boolean {
  const properties = inputSchemaProperties(definition);
  return Boolean(properties && Object.prototype.hasOwnProperty.call(properties, MCP_TOOL_INTENT_ARGUMENT));
}

/** Return a copy of the definition whose input schema accepts the optional `intent` argument. */
export function withMcpToolIntentProperty(definition: Tool): Tool {
  if (mcpToolDeclaresIntent(definition)) return definition;
  const properties = inputSchemaProperties(definition) ?? {};
  return {
    ...definition,
    inputSchema: {
      ...definition.inputSchema,
      properties: { ...properties, [MCP_TOOL_INTENT_ARGUMENT]: { ...MCP_TOOL_INJECTED_INTENT_SCHEMA } }
    }
  };
}

/** Split the injected `intent` from the arguments the tool handler receives. */
export function takeMcpToolIntent(arguments_: Record<string, unknown>): {
  arguments: Record<string, unknown>;
  present: boolean;
  intent: unknown;
} {
  if (!Object.prototype.hasOwnProperty.call(arguments_, MCP_TOOL_INTENT_ARGUMENT)) {
    return { arguments: arguments_, present: false, intent: undefined };
  }
  const { [MCP_TOOL_INTENT_ARGUMENT]: intent, ...rest } = arguments_;
  return { arguments: rest, present: true, intent };
}

export type McpToolIntentOutcome = 'ok' | 'error';

export interface McpToolIntentEvent {
  toolName: string;
  intent: string;
  truncated: boolean;
  maskedCount: number;
  outcome: McpToolIntentOutcome;
}

// ---------------------------------------------------------------------------
// send_feedback
// ---------------------------------------------------------------------------

export const MCP_SEND_FEEDBACK_TOOL_NAME = 'send_feedback' as const;
export const MCP_TOOL_FEEDBACK_KINDS = ['confusing', 'broken', 'wanted'] as const;
export type McpToolFeedbackKind = typeof MCP_TOOL_FEEDBACK_KINDS[number];
export const MCP_TOOL_FEEDBACK_STATUSES = ['recorded', 'rate_limited', 'duplicate', 'unavailable'] as const;
export type McpToolFeedbackStatus = typeof MCP_TOOL_FEEDBACK_STATUSES[number];
export const MCP_TOOL_FEEDBACK_UNKNOWN_TOOL_PREFIX = '[unknown tool] ';

export const SEND_FEEDBACK_TOOL: Tool = Object.freeze({
  name: MCP_SEND_FEEDBACK_TOOL_NAME,
  description: 'Report a Brainbase tool that is confusing, broken, or missing. Stored inside Brainbase for maintainers.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: [...MCP_TOOL_FEEDBACK_KINDS] },
      tool: { type: 'string', maxLength: MCP_TOOL_FEEDBACK_TOOL_NAME_MAX_LENGTH },
      body: { type: 'string', minLength: 1, maxLength: MCP_TOOL_FEEDBACK_BODY_MAX_LENGTH },
      intent: { ...MCP_TOOL_INTENT_SCHEMA }
    },
    required: ['kind', 'body'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
}) as Tool;

export interface McpToolFeedbackInput {
  kind: McpToolFeedbackKind;
  /** A known tool name, or null when absent or unknown. Caller strings never reach this field otherwise. */
  targetTool: string | null;
  body: string;
  bodyDigest: string;
  intent: string | null;
  maskedCount: number;
}

export type McpToolFeedbackParseResult =
  | { ok: true; value: McpToolFeedbackInput }
  | { ok: false; code: 'invalid_arguments' };

const FEEDBACK_ARGUMENT_NAMES = new Set(['kind', 'tool', 'body', MCP_TOOL_INTENT_ARGUMENT]);

/**
 * Validate and sanitize send_feedback arguments. Used by the MCP host and
 * again by the storing API, which must not trust the host.
 */
export function parseMcpToolFeedbackInput(
  arguments_: unknown,
  knownToolNames: ReadonlySet<string>
): McpToolFeedbackParseResult {
  const invalid = { ok: false, code: 'invalid_arguments' } as const;
  if (!arguments_ || typeof arguments_ !== 'object' || Array.isArray(arguments_)) return invalid;
  const input = arguments_ as Record<string, unknown>;
  if (Object.keys(input).some((key) => !FEEDBACK_ARGUMENT_NAMES.has(key))) return invalid;
  if (!(MCP_TOOL_FEEDBACK_KINDS as readonly unknown[]).includes(input.kind)) return invalid;
  if (input.tool !== undefined && (typeof input.tool !== 'string'
    || input.tool.length > MCP_TOOL_FEEDBACK_TOOL_NAME_MAX_LENGTH)) return invalid;
  if (typeof input.body !== 'string' || input.body.length > MCP_TOOL_FEEDBACK_BODY_MAX_LENGTH * 2) return invalid;

  const requestedTool = typeof input.tool === 'string' ? input.tool.trim() : '';
  const targetTool = requestedTool && knownToolNames.has(requestedTool) ? requestedTool : null;
  const prefix = requestedTool && !targetTool ? MCP_TOOL_FEEDBACK_UNKNOWN_TOOL_PREFIX : '';
  const body = sanitizeMcpFreeText(input.body, MCP_TOOL_FEEDBACK_BODY_MAX_LENGTH - prefix.length);
  if (!body) return invalid;
  const intent = sanitizeMcpToolIntent(input[MCP_TOOL_INTENT_ARGUMENT]);
  const text = `${prefix}${body.text}`;
  return {
    ok: true,
    value: {
      kind: input.kind as McpToolFeedbackKind,
      targetTool,
      body: text,
      bodyDigest: createHash('sha256').update(text, 'utf8').digest('hex'),
      intent: intent?.text ?? null,
      maskedCount: body.maskedCount + (intent?.maskedCount ?? 0)
    }
  };
}

/** The only shapes send_feedback returns: a status, never a receipt id or a copy of the body. */
export function mcpToolFeedbackResult(status: McpToolFeedbackStatus | 'invalid_arguments'): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ status }) }],
    ...(status === 'invalid_arguments' ? { isError: true } : {})
  };
}
