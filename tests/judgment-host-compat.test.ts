import { describe, expect, it, vi } from 'vitest';

import {
  JUDGMENT_HOST_COMPAT_ARGUMENTS,
  createJudgmentHostCompatPort,
  runJudgmentHostCompatCommand
} from '../src/judgment-host-compat.js';

const TURN_REF = `${'a'.repeat(64)}/${'b'.repeat(64)}`;
const REPAIR_ID = 'r-0123456789abcdef';

function implementation(overrides: Partial<Parameters<typeof createJudgmentHostCompatPort>[0]> = {}) {
  return {
    readEpisodeAudit: vi.fn((turnRef: string) => ({
      schema_version: 'brainbase-owner-audit-v1', turn_ref: turnRef, lines: ['🧠 a', '📚 b'], prefix: '🧠 a\n📚 b'
    })),
    readEpisodeRepair: vi.fn((turnRef: string, repairId: string) => ({
      schema_version: 'brainbase-judgment-repair-v1', turn_ref: turnRef, repair_id: repairId, stop_attempt: 2, instruction: 'fix'
    })),
    deliverQueuedJudgmentKnowledgeEvents: vi.fn(async () => ({ status: 'processed', delivered: 1 })),
    ...overrides
  };
}

async function run(argv: string[], impl = implementation()) {
  const out: string[] = [];
  const err: string[] = [];
  const result = await runJudgmentHostCompatCommand(['node', 'host.mjs', ...argv], {
    port: createJudgmentHostCompatPort(impl),
    env: { BRAINBASE_VAR_DIR: '/var/test' },
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text)
  });
  return { ...result, stdout: out.join(''), stderr: err.join(''), impl };
}

describe('judgment Host compatibility port', () => {
  it('prints the audit readback as one JSON line with the legacy shape', async () => {
    const result = await run([JUDGMENT_HOST_COMPAT_ARGUMENTS.readAudit, TURN_REF]);
    expect(result).toMatchObject({ handled: true, exitCode: 0, stderr: '' });
    expect(result.stdout).toBe(`${JSON.stringify({
      schema_version: 'brainbase-owner-audit-v1', turn_ref: TURN_REF, lines: ['🧠 a', '📚 b'], prefix: '🧠 a\n📚 b'
    })}\n`);
    expect(result.impl.readEpisodeAudit).toHaveBeenCalledWith(TURN_REF, { env: { BRAINBASE_VAR_DIR: '/var/test' } });
  });

  it('prints the repair readback with the legacy shape', async () => {
    const result = await run([JUDGMENT_HOST_COMPAT_ARGUMENTS.readRepair, TURN_REF, REPAIR_ID]);
    expect(result).toMatchObject({ handled: true, exitCode: 0, stderr: '' });
    expect(JSON.parse(result.stdout)).toEqual({
      schema_version: 'brainbase-judgment-repair-v1', turn_ref: TURN_REF, repair_id: REPAIR_ID, stop_attempt: 2, instruction: 'fix'
    });
  });

  it('fails loudly with the legacy failure word for bad arguments or malformed Host records', async () => {
    for (const argv of [
      [JUDGMENT_HOST_COMPAT_ARGUMENTS.readAudit],
      [JUDGMENT_HOST_COMPAT_ARGUMENTS.readAudit, 'invalid'],
      [JUDGMENT_HOST_COMPAT_ARGUMENTS.readAudit, TURN_REF, 'extra']
    ]) {
      expect(await run(argv)).toMatchObject({ exitCode: 1, stdout: '', stderr: 'judgment_audit_read_failed\n' });
    }
    for (const argv of [
      [JUDGMENT_HOST_COMPAT_ARGUMENTS.readRepair, TURN_REF],
      [JUDGMENT_HOST_COMPAT_ARGUMENTS.readRepair, TURN_REF, 'r-xyz']
    ]) {
      expect(await run(argv)).toMatchObject({ exitCode: 1, stdout: '', stderr: 'judgment_repair_read_failed\n' });
    }
    const tamperedAudit = implementation({
      readEpisodeAudit: vi.fn(() => ({ schema_version: 'brainbase-owner-audit-v1', turn_ref: TURN_REF, lines: ['a'], prefix: 'b' }))
    });
    expect(await run([JUDGMENT_HOST_COMPAT_ARGUMENTS.readAudit, TURN_REF], tamperedAudit))
      .toMatchObject({ exitCode: 1, stdout: '', stderr: 'judgment_audit_read_failed\n' });
    const otherTurn = implementation({
      readEpisodeRepair: vi.fn(() => ({
        schema_version: 'brainbase-judgment-repair-v1', turn_ref: TURN_REF, repair_id: 'r-ffffffffffffffff', stop_attempt: 1, instruction: 'x'
      }))
    });
    expect(await run([JUDGMENT_HOST_COMPAT_ARGUMENTS.readRepair, TURN_REF, REPAIR_ID], otherTurn))
      .toMatchObject({ exitCode: 1, stderr: 'judgment_repair_read_failed\n' });
    const throwing = implementation({ readEpisodeAudit: vi.fn(() => { throw new Error('judgment_episode_not_found'); }) });
    expect(await run([JUDGMENT_HOST_COMPAT_ARGUMENTS.readAudit, TURN_REF], throwing))
      .toMatchObject({ exitCode: 1, stderr: 'judgment_audit_read_failed\n' });
  });

  it('runs delivery silently and exits 1 only when the sender throws', async () => {
    const ok = await run([JUDGMENT_HOST_COMPAT_ARGUMENTS.deliverKnowledgeEvents]);
    expect(ok).toMatchObject({ handled: true, exitCode: 0, stdout: '', stderr: '' });
    expect(ok.impl.deliverQueuedJudgmentKnowledgeEvents).toHaveBeenCalledWith({ BRAINBASE_VAR_DIR: '/var/test' });
    const failing = await run([JUDGMENT_HOST_COMPAT_ARGUMENTS.deliverKnowledgeEvents], implementation({
      deliverQueuedJudgmentKnowledgeEvents: vi.fn(async () => { throw new Error('down'); })
    }));
    expect(failing).toMatchObject({ handled: true, exitCode: 1, stdout: '', stderr: '' });
  });

  it('prints only the contract fields of a Host record', async () => {
    const extra = implementation({
      readEpisodeAudit: vi.fn((turnRef: string) => ({
        schema_version: 'brainbase-owner-audit-v1', turn_ref: turnRef, lines: ['x'], prefix: 'x', secret_path: '/journal'
      }))
    });
    const result = await run([JUDGMENT_HOST_COMPAT_ARGUMENTS.readAudit, TURN_REF], extra);
    expect(Object.keys(JSON.parse(result.stdout))).toEqual(['schema_version', 'turn_ref', 'lines', 'prefix']);
  });

  it('leaves hook invocations to the Host', async () => {
    expect(await run([])).toMatchObject({ handled: false, exitCode: 0, stdout: '', stderr: '' });
    expect(() => createJudgmentHostCompatPort({} as never)).toThrow('judgment_host_compat_implementation_invalid');
  });
});
