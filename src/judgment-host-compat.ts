/**
 * Host compatibility port.
 *
 * Existing Hosts expose three non-hook command lines that other processes call
 * with a fixed shape:
 *
 *   node <host> --read-audit <session_ref>/<turn_ref>
 *   node <host> --read-repair <session_ref>/<turn_ref> r-<16 hex>
 *   node <host> --deliver-knowledge-events
 *
 * Audit / repair readback prints one JSON line on stdout, or writes a fixed
 * failure word on stderr and exits 1. Delivery prints nothing and exits 1 only
 * when the sender throws. This module keeps that contract in the public
 * package: a Host injects its journal readers and its sender, and the port
 * validates arguments and results so a malformed record fails loudly instead
 * of being printed as valid evidence.
 *
 * The port reads nothing itself: journals, credentials and organization
 * context stay with the injected Host functions.
 */

export const JUDGMENT_HOST_COMPAT_ARGUMENTS = Object.freeze({
  deliverKnowledgeEvents: '--deliver-knowledge-events',
  readAudit: '--read-audit',
  readRepair: '--read-repair'
} as const);

export const JUDGMENT_HOST_COMPAT_FAILURES = Object.freeze({
  audit: 'judgment_audit_read_failed',
  repair: 'judgment_repair_read_failed'
} as const);

const TURN_REF_PATTERN = /^[a-f0-9]{64}\/[a-f0-9]{64}$/u;
const REPAIR_ID_PATTERN = /^r-[a-f0-9]{16}$/u;

type Environment = Record<string, string | undefined>;

export interface JudgmentHostCompatAuditRead {
  schema_version: 'brainbase-owner-audit-v1';
  turn_ref: string;
  lines: string[];
  prefix: string;
}

export interface JudgmentHostCompatRepairRead {
  schema_version: 'brainbase-judgment-repair-v1';
  turn_ref: string;
  repair_id: string;
  stop_attempt: number;
  instruction: string;
}

export interface JudgmentHostCompatImplementation {
  readEpisodeAudit(turnRef: string, options: { env: Environment }): unknown;
  readEpisodeRepair(turnRef: string, repairId: string, options: { env: Environment }): unknown;
  deliverQueuedJudgmentKnowledgeEvents(env: Environment): unknown;
}

export interface JudgmentHostCompatPort {
  readEpisodeAudit(turnRef: string, options?: { env?: Environment }): Promise<JudgmentHostCompatAuditRead>;
  readEpisodeRepair(
    turnRef: string,
    repairId: string,
    options?: { env?: Environment }
  ): Promise<JudgmentHostCompatRepairRead>;
  deliverQueuedJudgmentKnowledgeEvents(env?: Environment): Promise<unknown>;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function fail(code: string): never {
  const error = new Error(code) as Error & { code: string };
  error.code = code;
  throw error;
}

export function isJudgmentHostCompatTurnRef(value: unknown): value is string {
  return typeof value === 'string' && TURN_REF_PATTERN.test(value);
}

export function isJudgmentHostCompatRepairId(value: unknown): value is string {
  return typeof value === 'string' && REPAIR_ID_PATTERN.test(value);
}

/** Validate an audit readback; returns exactly the Host's fields. */
export function verifyJudgmentHostCompatAuditRead(value: unknown, turnRef: string): JudgmentHostCompatAuditRead {
  const audit = record(value);
  if (!audit
    || audit.schema_version !== 'brainbase-owner-audit-v1'
    || audit.turn_ref !== turnRef
    || !Array.isArray(audit.lines)
    || !audit.lines.every((line) => typeof line === 'string')
    || typeof audit.prefix !== 'string'
    || audit.prefix !== (audit.lines as string[]).join('\n')) {
    fail('judgment_host_compat_audit_invalid');
  }
  // Return only the contract fields so extra Host fields never reach the CLI.
  return {
    schema_version: 'brainbase-owner-audit-v1',
    turn_ref: turnRef,
    lines: [...(audit.lines as string[])],
    prefix: audit.prefix as string
  };
}

/** Validate a repair readback; returns exactly the Host's fields. */
export function verifyJudgmentHostCompatRepairRead(
  value: unknown,
  turnRef: string,
  repairId: string
): JudgmentHostCompatRepairRead {
  const repair = record(value);
  if (!repair
    || repair.schema_version !== 'brainbase-judgment-repair-v1'
    || repair.turn_ref !== turnRef
    || repair.repair_id !== repairId
    || typeof repair.stop_attempt !== 'number'
    || !Number.isSafeInteger(repair.stop_attempt)
    || typeof repair.instruction !== 'string') {
    fail('judgment_host_compat_repair_invalid');
  }
  return {
    schema_version: 'brainbase-judgment-repair-v1',
    turn_ref: turnRef,
    repair_id: repairId,
    stop_attempt: repair.stop_attempt as number,
    instruction: repair.instruction as string
  };
}

/** Bind a Host's journal readers and sender behind the legacy call shape. */
export function createJudgmentHostCompatPort(implementation: JudgmentHostCompatImplementation): JudgmentHostCompatPort {
  if (!implementation
    || typeof implementation.readEpisodeAudit !== 'function'
    || typeof implementation.readEpisodeRepair !== 'function'
    || typeof implementation.deliverQueuedJudgmentKnowledgeEvents !== 'function') {
    throw new TypeError('judgment_host_compat_implementation_invalid');
  }
  return Object.freeze({
    async readEpisodeAudit(turnRef: string, { env = process.env as Environment }: { env?: Environment } = {}) {
      if (!isJudgmentHostCompatTurnRef(turnRef)) fail('judgment_audit_turn_ref_invalid');
      return verifyJudgmentHostCompatAuditRead(await implementation.readEpisodeAudit(turnRef, { env }), turnRef);
    },
    async readEpisodeRepair(
      turnRef: string,
      repairId: string,
      { env = process.env as Environment }: { env?: Environment } = {}
    ) {
      if (!isJudgmentHostCompatTurnRef(turnRef) || !isJudgmentHostCompatRepairId(repairId)) {
        fail('judgment_repair_reference_invalid');
      }
      return verifyJudgmentHostCompatRepairRead(
        await implementation.readEpisodeRepair(turnRef, repairId, { env }),
        turnRef,
        repairId
      );
    },
    async deliverQueuedJudgmentKnowledgeEvents(env: Environment = process.env as Environment) {
      return implementation.deliverQueuedJudgmentKnowledgeEvents(env);
    }
  });
}

export interface JudgmentHostCompatCommandResult {
  /** False when argv is not a compatibility command; the Host handles it as a hook. */
  handled: boolean;
  exitCode: number;
}

/**
 * Run one compatibility command with the legacy process contract.
 * `argv` is `process.argv` (`[node, script, flag, ...args]`).
 */
export async function runJudgmentHostCompatCommand(
  argv: readonly string[],
  {
    port,
    env = process.env as Environment,
    stdout = (text: string) => { process.stdout.write(text); },
    stderr = (text: string) => { process.stderr.write(text); }
  }: {
    port: JudgmentHostCompatPort;
    env?: Environment;
    stdout?: (text: string) => void;
    stderr?: (text: string) => void;
  }
): Promise<JudgmentHostCompatCommandResult> {
  const command = argv[2];
  if (command === JUDGMENT_HOST_COMPAT_ARGUMENTS.deliverKnowledgeEvents) {
    try {
      await port.deliverQueuedJudgmentKnowledgeEvents(env);
      return { handled: true, exitCode: 0 };
    } catch {
      return { handled: true, exitCode: 1 };
    }
  }
  if (command === JUDGMENT_HOST_COMPAT_ARGUMENTS.readRepair) {
    try {
      if (argv.length !== 5) fail('judgment_repair_arguments_invalid');
      stdout(`${JSON.stringify(await port.readEpisodeRepair(argv[3], argv[4], { env }))}\n`);
      return { handled: true, exitCode: 0 };
    } catch {
      stderr(`${JUDGMENT_HOST_COMPAT_FAILURES.repair}\n`);
      return { handled: true, exitCode: 1 };
    }
  }
  if (command === JUDGMENT_HOST_COMPAT_ARGUMENTS.readAudit) {
    try {
      if (argv.length !== 4) fail('judgment_audit_arguments_invalid');
      stdout(`${JSON.stringify(await port.readEpisodeAudit(argv[3], { env }))}\n`);
      return { handled: true, exitCode: 0 };
    } catch {
      stderr(`${JUDGMENT_HOST_COMPAT_FAILURES.audit}\n`);
      return { handled: true, exitCode: 1 };
    }
  }
  return { handled: false, exitCode: 0 };
}
