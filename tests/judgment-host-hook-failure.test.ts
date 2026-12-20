import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadJudgmentHostOptionsModule, runCli } from '../src/cli.js';
import {
  blockedJudgmentOutput,
  handleJudgmentHookFailure,
  judgmentHookFailureReasonCode,
  processJudgmentHook,
  type JudgmentHostOptions
} from '../src/judgment-host.js';

const dirs: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function root() {
  const dir = await mkdtemp(join(tmpdir(), 'hook-failure-'));
  dirs.push(dir);
  return dir;
}

const identity = { session_id: 'session-failure', turn_id: 'turn-1' };
const failingResolver = () => Promise.reject(new Error('resolver said: secret-token-value'));

/** Runs a hook the way the CLI does: the failure handler decides on any error. */
async function hook(payload: Record<string, unknown>, options: JudgmentHostOptions) {
  try {
    return { kind: 'output', output: await processJudgmentHook(payload, options) };
  } catch (error) {
    return handleJudgmentHookFailure(payload, error, options);
  }
}

describe('reason codes', () => {
  it('keeps only a fixed judgment_* code', () => {
    expect(judgmentHookFailureReasonCode(new Error('judgment_tool_event_conflict'))).toBe('judgment_tool_event_conflict');
    expect(judgmentHookFailureReasonCode(new Error('judgment_journal_invalid:abc.json'))).toBe('judgment_journal_invalid');
    expect(judgmentHookFailureReasonCode(new Error('/home/user/.secret: ENOENT'))).toBe('judgment_hook_failed');
  });
});

describe('hookFailure port: not injected', () => {
  it('blocks the turn, and exits 1 for a Stop continuation, as before', async () => {
    const error = new Error('judgment_x');
    expect(await handleJudgmentHookFailure({ hook_event_name: 'UserPromptSubmit', ...identity }, error))
      .toEqual({ kind: 'output', output: blockedJudgmentOutput('judgment_x') });
    expect(await handleJudgmentHookFailure({ hook_event_name: 'Stop', stop_hook_active: true, ...identity }, error))
      .toEqual({ kind: 'exit', code: 1, stderr: 'judgment_x\n' });
  });
});

describe('hookFailure port: injected', () => {
  it('continues a turn that could not start, without recording or finalizing a judgment', async () => {
    const dir = await root();
    const journal = join(dir, 'journal');
    const decide = vi.fn(() => 'continue' as const);
    const options: JudgmentHostOptions = { env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal }, resolver: failingResolver, hookFailure: { decide } };
    const started = await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity }, options);
    expect(started).toEqual({ kind: 'output', output: { systemMessage: expect.stringContaining('判断なしで続けます') } });
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ hook_event_name: 'UserPromptSubmit', turn_id: 'turn-1' }));
    expect(decide.mock.calls[0][0].reason_code).toMatch(/^judgment_/u);

    const pre = await hook({ hook_event_name: 'PreToolUse', ...identity, tool_name: 'Read', tool_input: {} }, options);
    expect(JSON.stringify(pre)).toContain('judgment_start_failed');
    expect(JSON.stringify(pre)).not.toContain('deny');
    expect(await hook({ hook_event_name: 'PostToolUse', ...identity, tool_use_id: 't', tool_name: 'search', tool_input: {}, tool_response: { content: [] } }, options))
      .toEqual({ kind: 'output', output: {} });
    const stop = await hook({ hook_event_name: 'Stop', ...identity, last_assistant_message: '回答' }, options);
    expect(stop).toEqual({ kind: 'output', output: { systemMessage: expect.stringContaining('確定をしていません') } });

    const files = (await readdir(journal, { recursive: true })).map(String).filter((name) => name.endsWith('.json'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^diagnostics\//u);
    const diagnostic = await readFile(join(journal, files[0]), 'utf8');
    expect(JSON.parse(diagnostic)).toMatchObject({ schema_version: 'brainbase-judgment-start-failure-v1', turn_id: 'turn-1' });
    expect(diagnostic).not.toContain('secret-token-value');
  });

  it('blocks when the port says block, answers anything else, or fails', async () => {
    const dir = await root();
    for (const decide of [() => 'block' as const, () => 'maybe' as never, () => { throw new Error('x'); }]) {
      const options: JudgmentHostOptions = { env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(dir, 'journal') }, resolver: failingResolver, hookFailure: { decide } };
      const result = await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'x', ...identity }, options);
      expect(result).toMatchObject({ kind: 'output', output: { continue: false } });
    }
    const written = (await readdir(join(dir, 'journal'), { recursive: true }).catch(() => [])).map(String);
    expect(written.some((name) => name.startsWith('diagnostics'))).toBe(false);
  });

  it('turns a later hook failure into a warning on continue', async () => {
    const options: JudgmentHostOptions = { hookFailure: { decide: () => 'continue' } };
    expect(await handleJudgmentHookFailure({ hook_event_name: 'Stop', stop_hook_active: true, ...identity }, new Error('judgment_stop_repair_exhausted'), options))
      .toEqual({ kind: 'output', output: { systemMessage: expect.stringContaining('judgment_stop_repair_exhausted') } });
    const pre = await handleJudgmentHookFailure({ hook_event_name: 'PreToolUse', ...identity }, new Error('judgment_y'), options);
    expect(JSON.stringify(pre)).toContain('judgment_y');
  });

  it('lets a later start of the same turn win over its diagnostic', async () => {
    const dir = await root();
    const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(dir, 'journal') };
    const hookFailure = { decide: () => 'continue' as const };
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity }, { env, resolver: failingResolver, hookFailure });
    const started = await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity }, { env, hookFailure });
    expect(started).toMatchObject({ kind: 'output', output: { receipt: expect.any(Object) } });
    const recorded = await hook({
      hook_event_name: 'PostToolUse', ...identity, tool_use_id: 't', tool_name: 'search', tool_input: { query: 'Alpha' },
      tool_response: { content: [{ type: 'text', text: '{"results":[]}' }] }
    }, { env, hookFailure });
    expect(JSON.stringify(recorded)).toContain('Alpha');
  });

  it('keeps the turn in start-failed mode through Stop when turnContext fails after episode creation', async () => {
    const dir = await root();
    const journal = join(dir, 'journal');
    const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal };
    const options: JudgmentHostOptions = {
      env,
      hookFailure: { decide: () => 'continue' as const },
      turnContext: { instructions: () => { throw new Error('turn context unavailable'); } }
    };

    const started = await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity }, options);
    expect(started).toEqual({
      kind: 'output',
      output: { systemMessage: expect.stringContaining('judgment_turn_context_unavailable') }
    });

    const filesBeforeStop = (await readdir(journal, { recursive: true })).map(String);
    expect(filesBeforeStop.some((name) => name.endsWith('.episode.json'))).toBe(true);
    expect(filesBeforeStop.some((name) => name.startsWith('diagnostics/') && name.endsWith('.start-failure.json'))).toBe(true);

    const pre = await hook({ hook_event_name: 'PreToolUse', ...identity, tool_name: 'Read', tool_input: {} }, options);
    expect(JSON.stringify(pre)).toContain('judgment_start_failed');
    expect(JSON.stringify(pre)).not.toContain('deny');

    const post = await hook({
      hook_event_name: 'PostToolUse', ...identity, tool_use_id: 'tool-1', tool_name: 'search',
      tool_input: { query: 'Alpha' }, tool_response: { content: [{ type: 'text', text: '{"results":[]}' }] }
    }, options);
    expect(post).toEqual({ kind: 'output', output: {} });

    const stop = await hook({ hook_event_name: 'Stop', ...identity, last_assistant_message: '回答' }, options);
    expect(stop).toEqual({ kind: 'output', output: { systemMessage: expect.stringContaining('確定をしていません') } });

    const filesAfterStop = (await readdir(journal, { recursive: true })).map(String);
    expect(filesAfterStop.some((name) => name.endsWith('.final.json'))).toBe(false);
  });

  it('clears the start-failure diagnostic and finalizes on Stop once a retry succeeds through turnContext', async () => {
    const dir = await root();
    const journal = join(dir, 'journal');
    const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal };
    const hookFailure = { decide: () => 'continue' as const };

    let shouldFailContext = true;
    const options: JudgmentHostOptions = {
      env,
      hookFailure,
      turnContext: {
        instructions: () => {
          if (shouldFailContext) throw new Error('turn context unavailable');
          return '組織指示: 完了前に根拠確認';
        }
      }
    };

    const firstStart = await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity }, options);
    expect(firstStart).toEqual({
      kind: 'output',
      output: { systemMessage: expect.stringContaining('judgment_turn_context_unavailable') }
    });

    shouldFailContext = false;
    const retryStart = await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity }, options);
    expect(retryStart).toMatchObject({ kind: 'output', output: { receipt: expect.any(Object) } });
    const additionalContext = (retryStart as { output: { hookSpecificOutput: { additionalContext: string } } })
      .output.hookSpecificOutput.additionalContext;
    expect(additionalContext).toContain('組織指示: 完了前に根拠確認');

    const filesAfterRetry = (await readdir(journal, { recursive: true })).map(String);
    expect(filesAfterRetry.some((name) => name.startsWith('diagnostics/') && name.endsWith('.start-failure.json'))).toBe(false);

    const ownerLine = additionalContext.split('\n').find((line) => line.startsWith('🧠')) ?? '';
    const post = await hook({
      hook_event_name: 'PostToolUse', ...identity, tool_use_id: 'tool-1', tool_name: 'search',
      tool_input: { query: 'Alpha' }, tool_response: { content: [{ type: 'text', text: '{"results":[]}' }] }
    }, options);
    const searchLine = (post as { output: { systemMessage: string } }).output.systemMessage;
    expect(searchLine).toContain('Alpha');

    const stop = await hook({
      hook_event_name: 'Stop', ...identity, last_assistant_message: [ownerLine, searchLine, '回答'].join('\n')
    }, options);
    expect(stop).toMatchObject({ kind: 'output', output: { completion_status: 'complete' } });

    const filesAfterStop = (await readdir(journal, { recursive: true })).map(String);
    expect(filesAfterStop.some((name) => name.endsWith('.final.json'))).toBe(true);
  });
});

describe('turnContext port', () => {
  it('appends the organization instructions after the Host lines', async () => {
    const dir = await root();
    const instructions = vi.fn(() => '組織指示: 承認なしで外部送信しない');
    const output = await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity, cwd: dir }, {
      env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(dir, 'journal') }, turnContext: { instructions }
    });
    const context = (output as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
    expect(context.split('\n').at(-1)).toBe('組織指示: 承認なしで外部送信しない');
    expect(context.split('\n').some((line) => line.startsWith('🧠'))).toBe(true);
    expect(instructions).toHaveBeenCalledWith(expect.objectContaining({ session_id: 'session-failure', turn_id: 'turn-1', cwd: dir, request: 'Alphaを検索して' }));
  });

  it('fails the hook on a failing port or an oversized answer', async () => {
    const dir = await root();
    const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(dir, 'journal') };
    await expect(processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'x', ...identity }, { env, turnContext: { instructions: () => { throw new Error('raw'); } } }))
      .rejects.toThrow('judgment_turn_context_unavailable');
    await expect(processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'x', ...identity }, { env, turnContext: { instructions: () => 'x'.repeat(8001) } }))
      .rejects.toThrow('judgment_turn_context_invalid');
  });

  it('isolates the receipt passed to instructions so nested mutations do not diverge returned and persisted receipts', async () => {
    const dir = await root();
    const journal = join(dir, 'journal');
    const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal };
    const sha = (value: string) => createHash('sha256').update(value).digest('hex');
    const episodePath = join(journal, sha(identity.session_id), `${sha(identity.turn_id)}.episode.json`);
    const payload = { hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity, cwd: dir };
    let returnBlock = false;
    const mutateReceipt = ({ receipt }: { receipt: { selected_dag_ids: string[]; classification_evidence: { source_turn_ids: string[] }; active_nodes: string[]; status: 'resolved' | 'needs_clarification' } }) => {
      receipt.selected_dag_ids.length = 0;
      receipt.classification_evidence.source_turn_ids.push('tampered-turn');
      receipt.active_nodes.length = 0;
      receipt.status = 'needs_clarification';
      return returnBlock ? '組織指示: 根拠確認' : null;
    };

    const initial = await processJudgmentHook(payload, { env, turnContext: { instructions: mutateReceipt } }) as {
      receipt: Record<string, unknown>;
      hookSpecificOutput: { additionalContext: string };
    };
    const persisted = JSON.parse(await readFile(episodePath, 'utf8')) as {
      adoption: { receipt: Record<string, unknown> };
    };
    expect(initial.receipt).toEqual(persisted.adoption.receipt);
    expect(initial.receipt.selected_dag_ids).toContain('knowledge.v1');
    expect((initial.receipt.classification_evidence as { source_turn_ids: string[] }).source_turn_ids).not.toContain('tampered-turn');
    expect(initial.receipt.status).toBe('resolved');

    returnBlock = true;
    const replayed = await processJudgmentHook(payload, { env, turnContext: { instructions: mutateReceipt } }) as {
      receipt: Record<string, unknown>;
      hookSpecificOutput: { additionalContext: string };
    };
    const persistedAfterReplay = JSON.parse(await readFile(episodePath, 'utf8')) as {
      adoption: { receipt: Record<string, unknown> };
    };
    expect(replayed.receipt).toEqual(persistedAfterReplay.adoption.receipt);
    expect(replayed.receipt.selected_dag_ids).toContain('knowledge.v1');
    expect(replayed.hookSpecificOutput.additionalContext).toContain('組織指示: 根拠確認');
  });
});

describe('judgment:hook --options-module', () => {
  function capture() {
    let stdout = '';
    let stderr = '';
    return {
      io: { stdout: { write: (chunk: string) => { stdout += chunk; } }, stderr: { write: (chunk: string) => { stderr += chunk; } } },
      stdout: () => stdout,
      stderr: () => stderr
    };
  }

  it('loads the organization options and uses its failure decision', async () => {
    const dir = await root();
    vi.stubEnv('BRAINBASE_JUDGMENT_JOURNAL_DIR', join(dir, 'journal'));
    const module = join(dir, 'options.mjs');
    await writeFile(module, [
      'export function createJudgmentHostOptions({ env }) {',
      '  if (!env) throw new Error("no env");',
      '  return {',
      '    resolver: () => Promise.reject(new Error("judgment_org_resolver_down")),',
      '    hookFailure: { decide: () => "continue" }',
      '  };',
      '}'
    ].join('\n'));
    const output = capture();
    const code = await runCli(['judgment:hook', '--options-module', module], {
      ...output.io,
      stdin: Readable.from([JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'x', ...identity })])
    });
    expect(code).toBe(0);
    expect(JSON.parse(output.stdout())).toEqual({ systemMessage: expect.stringContaining('judgment_org_resolver_down') });
  });

  it('fails loudly on a relative path, a missing export or a non-object', async () => {
    const dir = await root();
    await expect(loadJudgmentHostOptionsModule('options.mjs')).rejects.toThrow('judgment_options_module_invalid');
    await expect(loadJudgmentHostOptionsModule(join(dir, 'missing.mjs'))).rejects.toThrow('judgment_options_module_unavailable');
    const noExport = join(dir, 'none.mjs');
    await writeFile(noExport, 'export const other = 1;\n');
    await expect(loadJudgmentHostOptionsModule(noExport)).rejects.toThrow('createJudgmentHostOptions is not exported');
    const notObject = join(dir, 'array.mjs');
    await writeFile(notObject, 'export const createJudgmentHostOptions = () => [];\n');
    await expect(loadJudgmentHostOptionsModule(notObject)).rejects.toThrow('must return an object');
    const output = capture();
    expect(await runCli(['judgment:hook', '--options-module', 'relative.mjs'], {
      ...output.io,
      stdin: Readable.from([JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'x', ...identity })])
    })).toBe(0);
    expect(JSON.parse(output.stdout())).toMatchObject({ continue: false });
  });
});
