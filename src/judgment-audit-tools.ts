import type { Tool } from '@modelcontextprotocol/sdk/types.js';

const JUDGMENT_AUDIT_TOOL_NAME = 'brainbase_judgment_audit_read';
const OWNER_AUDIT_SCHEMA_VERSION = 'brainbase-owner-audit-v1';
const TURN_REF_PATTERN = /^[a-f0-9]{64}\/[a-f0-9]{64}$/u;
export type JudgmentAuditReadData = {
  schema_version: 'brainbase-owner-audit-v1';
  turn_ref: string;
  lines: string[];
  prefix: string;
};

export type JudgmentAuditToolDependencies = {
  /** Read the current caller's audit record through the authenticated host. */
  readAudit: (turnRef: string) => Promise<unknown>;
};

export type JudgmentAuditToolResult =
  | { status: 'ok'; data: JudgmentAuditReadData }
  | { status: 'error'; error: { code: string; message: string } }
  | null;

export const judgmentAuditTools: Tool[] = [{
  name: JUDGMENT_AUDIT_TOOL_NAME,
  description: 'Read-only check of the Host-confirmed owner-audit block for the current turn, as recorded in the Host journal. After all business tools, call this immediately before brainbase_judgment_state_record when that state tool is required (it remains the final tool call), or immediately before the final answer otherwise. Do not paste or copy data.prefix (the 🧠/📚/⚠️ audit block) into the user-facing answer or chat body: the Host projects the audit block separately through its Host-side projection. If any business tool is used after this call, call it again so the check reflects the latest Host journal. This tool does not record state or replace the Stop audit check.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object',
    properties: {
      turn_ref: {
        type: 'string',
        pattern: '^[a-f0-9]{64}/[a-f0-9]{64}$',
        description: 'The Host-issued session/turn reference, copied unchanged from the resolver contract.',
      },
    },
    required: ['turn_ref'],
    additionalProperties: false,
  },
}];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
}

function isValidTurnRef(value: unknown): value is string {
  return typeof value === 'string' && TURN_REF_PATTERN.test(value);
}

function isValidAuditData(value: unknown, turnRef: string): value is JudgmentAuditReadData {
  if (!isRecord(value) || !hasOnlyKeys(value, ['schema_version', 'turn_ref', 'lines', 'prefix'])) return false;
  if (value.schema_version !== OWNER_AUDIT_SCHEMA_VERSION || value.turn_ref !== turnRef) return false;
  if (!Array.isArray(value.lines)
    || value.lines.length === 0
    || !value.lines.every((line) => typeof line === 'string' && line.length > 0)
    || typeof value.prefix !== 'string'
    || value.prefix.length === 0) {
    return false;
  }
  return value.prefix === value.lines.join('\n');
}

function invalidInput(): Exclude<JudgmentAuditToolResult, null | { status: 'ok'; data: JudgmentAuditReadData }> {
  return {
    status: 'error',
    error: {
      code: 'judgment_audit_input_invalid',
      message: 'Judgment audit read requires exactly one lowercase hexadecimal session/turn reference in the form <64-hex>/<64-hex>',
    },
  };
}

function invalidResponse(): Exclude<JudgmentAuditToolResult, null | { status: 'ok'; data: JudgmentAuditReadData }> {
  return {
    status: 'error',
    error: {
      code: 'judgment_audit_response_invalid',
      message: 'Host returned an invalid brainbase-owner-audit-v1 response',
    },
  };
}

function unavailable(): Exclude<JudgmentAuditToolResult, null | { status: 'ok'; data: JudgmentAuditReadData }> {
  return {
    status: 'error',
    error: {
      code: 'judgment_audit_unavailable',
      message: 'Host owner audit could not be read',
    },
  };
}

export async function handleJudgmentAuditToolCall(
  name: string,
  args: Record<string, unknown>,
  dependencies: JudgmentAuditToolDependencies,
): Promise<JudgmentAuditToolResult> {
  if (name !== JUDGMENT_AUDIT_TOOL_NAME) return null;
  if (!isRecord(args)
    || !hasOnlyKeys(args, ['turn_ref'])
    || !isValidTurnRef(args.turn_ref)) {
    return invalidInput();
  }

  const turnRef = args.turn_ref;
  try {
    const data = await dependencies.readAudit(turnRef);
    return isValidAuditData(data, turnRef) ? { status: 'ok', data } : invalidResponse();
  } catch {
    return unavailable();
  }
}
