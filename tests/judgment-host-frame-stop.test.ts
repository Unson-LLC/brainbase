import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { processJudgmentHook, type JudgmentFramePort, type JudgmentFrameStopContext } from '../src/judgment-host.js';
import { judgmentFrameToolEvidence } from '../src/judgment-frame-evidence.js';
import { createLocalJudgmentHistorySource } from '../src/judgment-history.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const hash = (value: string) => `sha256:${sha(value)}`;
const catalogA = `sha256:${'a'.repeat(64)}`;
const catalogB = `sha256:${'b'.repeat(64)}`;
const body = '承認の境界を守る。';
const selections = [{ kind: 'philosophy', ref: 'phi_guardrails', why: '承認の境界' }];
const text = (value: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

const catalogResponse = (digest: string) => text({
  status: 'ok', data: { schema_version: 'brainbase-judgment-frame-catalog-v1', catalog_digest: digest, catalog: '一覧の本文' }
});
const readInput = (digest: string) => ({ catalog_digest: digest, selections });
const readResponse = (digest: string, recordBody = body) => text({
  status: 'ok',
  data: {
    schema_version: 'brainbase-judgment-frame-read-v1',
    catalog_digest: digest,
    records: [{
      kind: 'philosophy', ref: 'phi_guardrails', body: recordBody, body_digest: hash(body),
      version: '2', version_source: 'graph', applicability_scope: '外部変更', applicability_scope_source: 'graph'
    }]
  }
});
const recordInput = (digest: string) => ({
  catalog_digest: digest,
  selections,
  none: { objective: '効く目的が無い', model: '予測に使う世界モデルが無い' },
  chosen_option: '案A',
  options: [{ label: '案A', uses: [{ ref: 'phi_guardrails', role: 'constraint', note: '承認を残す', verdict: 'satisfied' }] }],
  public_frame: { summary: '要約', reason: '理由' }
});
const recordResponse = (digest: string) => text({
  status: 'ok',
  data: {
    schema_version: 'brainbase-judgment-frame-v1', catalog_digest: digest,
    selections: [{ ref: 'phi_guardrails', kind: 'philosophy' }], option_count: 1, chosen_option: '案A', escalations: []
  }
});

async function journal() {
  const root = await mkdtemp(join(tmpdir(), 'judgment-frame-stop-'));
  dirs.push(root);
  return { root, env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, 'journal') } };
}

async function turn(
  { root, env }: Awaited<ReturnType<typeof journal>>,
  sessionId: string,
  turnId: string,
  judgmentFrame?: JudgmentFramePort
) {
  const options = { env, ...(judgmentFrame ? { judgmentFrame } : {}) };
  const identity = { session_id: sessionId, turn_id: turnId, cwd: root };
  const started = await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'こんにちは', ...identity }, options);
  const lines = (started.hookSpecificOutput?.additionalContext ?? '').split('\n');
  const audit = [lines.find((line) => line.startsWith('🧠')) ?? '', '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓'];
  let sequence = 0;
  const call = (toolName: string, input: unknown, response: unknown, event = 'PostToolUse', toolUseId = `tool-${turnId}-${++sequence}`) =>
    processJudgmentHook({
      hook_event_name: event, ...identity, tool_use_id: toolUseId,
      tool_name: `mcp__brainbase__${toolName}`, tool_input: input, tool_response: response
    }, options);
  const catalog = (digest = catalogA) => call('brainbase_judgment_frame_catalog', {}, catalogResponse(digest));
  const read = (digest = catalogA) => call('brainbase_judgment_frame_read', readInput(digest), readResponse(digest));
  const record = (digest = catalogA) => call('brainbase_judgment_frame_record', recordInput(digest), recordResponse(digest));
  const stop = (stopHookActive = false) => processJudgmentHook({
    hook_event_name: 'Stop', ...identity, stop_hook_active: stopHookActive,
    last_assistant_message: [...audit, '回答'].join('\n')
  }, options);
  const directory = join(env.BRAINBASE_JUDGMENT_JOURNAL_DIR, sha(sessionId));
  const frameEvents = join(directory, `${sha(turnId)}.frame-evidence`);
  const final = join(directory, `${sha(turnId)}.final.json`);
  return { call, catalog, read, record, stop, frameEvents, final };
}

const always = (extra: Partial<JudgmentFramePort> = {}): JudgmentFramePort => ({ required: () => true, ...extra });

describe('judgmentFrameToolEvidence', () => {
  it('keeps references and digests, never the body, the option label or the reasons', () => {
    const read = judgmentFrameToolEvidence({
      toolName: 'mcp__brainbase__brainbase_judgment_frame_read', input: readInput(catalogA), response: readResponse(catalogA)
    });
    const frame = judgmentFrameToolEvidence({
      toolName: 'brainbase_judgment_frame_record', input: recordInput(catalogA), response: recordResponse(catalogA)
    });
    expect(read).toMatchObject({ event_kind: 'frame_read', success: true });
    expect(frame).toMatchObject({
      event_kind: 'frame', success: true,
      safe_metadata: { judgment_frame: { catalog_digest: catalogA, application_complete: true } }
    });
    const kept = JSON.stringify([read, frame]);
    for (const secret of [body, '案A', '承認を残す', '効く目的が無い', '要約']) expect(kept).not.toContain(secret);
  });

  it('accepts the bare result and the { status, data } envelope, and rejects a failed or mismatched one', () => {
    const data = { schema_version: 'brainbase-judgment-frame-catalog-v1', catalog_digest: catalogA, catalog: '一覧' };
    for (const response of [data, { status: 'ok', data }, { structuredContent: data }]) {
      expect(judgmentFrameToolEvidence({ toolName: 'brainbase_judgment_frame_catalog', input: {}, response }))
        .toMatchObject({ success: true, safe_metadata: { judgment_frame_catalog: { catalog_digest: catalogA } } });
    }
    expect(judgmentFrameToolEvidence({ toolName: 'brainbase_judgment_frame_catalog', input: {}, response: { status: 'error', data } }))
      .toMatchObject({ success: false });
    expect(judgmentFrameToolEvidence({ toolName: 'brainbase_judgment_frame_catalog', input: {}, response: data, failed: true }))
      .toMatchObject({ success: false });
    expect(judgmentFrameToolEvidence({
      toolName: 'brainbase_judgment_frame_record', input: recordInput(catalogB), response: recordResponse(catalogA)
    })).toMatchObject({ success: false });
    expect(judgmentFrameToolEvidence({ toolName: 'search', input: {}, response: data })).toBeNull();
  });
});

describe('Stop checks the judgment frame through the judgmentFrame port', () => {
  it('leaves PostToolUse and Stop unchanged without the port', async () => {
    const t = await turn(await journal(), 's1', 't1');
    expect(await t.catalog()).toEqual({});
    expect(existsSync(t.frameEvents)).toBe(false);
    expect(await t.stop()).toMatchObject({ completion_status: 'complete', event_count: 0 });
  });

  it('completes a turn that read the catalog, read the bodies and then recorded the frame', async () => {
    const t = await turn(await journal(), 's1', 't1', always());
    expect(await t.catalog()).toEqual({});
    expect(await t.read()).toEqual({});
    expect(await t.record()).toEqual({});
    // Frame evidence stays outside the knowledge event set the final receipt binds.
    expect(await t.stop()).toMatchObject({ completion_status: 'complete', event_count: 0 });
    const kept = readdirSync(t.frameEvents).map((name) => readFileSync(join(t.frameEvents, name), 'utf8')).join('\n');
    expect(kept).not.toContain(body);
    expect(kept).not.toContain('一覧の本文');
  });

  it('sends an incomplete turn back once, then fails without a final receipt', async () => {
    const t = await turn(await journal(), 's1', 't1', always());
    expect(await t.stop()).toMatchObject({ decision: 'block', block_kind: 'judgment_frame' });
    await expect(t.stop(true)).rejects.toThrow('judgment_frame_incomplete');
    expect(existsSync(t.final)).toBe(false);
  });

  it('completes after the model records the frame following the send-back', async () => {
    const t = await turn(await journal(), 's1', 't1', always());
    expect(await t.stop()).toMatchObject({ block_kind: 'judgment_frame' });
    await t.catalog();
    await t.read();
    await t.record();
    expect(await t.stop(true)).toMatchObject({ completion_status: 'complete' });
  });

  it('does not count a read after the record, a failed read, or a read with another digest', async () => {
    const j = await journal();
    const late = await turn(j, 's1', 't1', always());
    await late.catalog();
    await late.record();
    await late.read();
    expect(await late.stop()).toMatchObject({ block_kind: 'judgment_frame' });

    const failed = await turn(j, 's2', 't1', always());
    await failed.catalog();
    await failed.call('brainbase_judgment_frame_read', readInput(catalogA), readResponse(catalogA), 'PostToolUseFailure');
    await failed.call('brainbase_judgment_frame_read', readInput(catalogA), readResponse(catalogA, '改変した本文'));
    await failed.record();
    expect(await failed.stop()).toMatchObject({ block_kind: 'judgment_frame' });
  });

  it('skips the check when the port says the turn needs no frame, and gives the port the turn', async () => {
    const seen: JudgmentFrameStopContext[] = [];
    const t = await turn(await journal(), 's1', 't1', { required: (context) => { seen.push(context); return false; } });
    await t.catalog();
    expect(await t.stop()).toMatchObject({ completion_status: 'complete' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ turn_id: 't1', request: 'こんにちは', stop_hook_active: false });
    expect(seen[0].frame_events.map((event) => event.event_kind)).toEqual(['frame_catalog']);
    expect(seen[0].receipt.turn_id).toBe('t1');
  });

  it('treats a replayed call as one event and fails on a different call with the same tool_use_id', async () => {
    const t = await turn(await journal(), 's1', 't1', always());
    await t.call('brainbase_judgment_frame_catalog', {}, catalogResponse(catalogA), 'PostToolUse', 'same');
    await t.call('brainbase_judgment_frame_catalog', {}, catalogResponse(catalogA), 'PostToolUse', 'same');
    expect(readdirSync(t.frameEvents)).toHaveLength(1);
    await expect(t.call('brainbase_judgment_frame_catalog', {}, catalogResponse(catalogB), 'PostToolUse', 'same'))
      .rejects.toThrow('judgment_frame_event_conflict');
  });

  it('keeps judgment history readable: the frame evidence is not an unreadable journal entry', async () => {
    const j = await journal();
    const t = await turn(j, 's1', 't1', always());
    await t.catalog();
    await t.read();
    await t.record();
    await t.stop();
    const history = await createLocalJudgmentHistorySource({ root: j.env.BRAINBASE_JUDGMENT_JOURNAL_DIR }).read();
    expect(history.status).toBe('available');
  });

  it('keeps no record call whose selections are not short references of known kinds', async () => {
    const t = await turn(await journal(), 's1', 't1', always());
    await t.catalog();
    await t.read();
    const input = { ...recordInput(catalogA), selections: [{ kind: 'philosophy', ref: body.repeat(40), why: 'x' }] };
    await t.call('brainbase_judgment_frame_record', input, recordResponse(catalogA));
    const kept = readdirSync(t.frameEvents).map((name) => JSON.parse(readFileSync(join(t.frameEvents, name), 'utf8')));
    expect(kept.at(-1)).toMatchObject({ event_kind: 'frame', success: false, safe_metadata: {} });
    expect(JSON.stringify(kept)).not.toContain(body);
    expect(await t.stop()).toMatchObject({ block_kind: 'judgment_frame' });
  });

  it('fails the Stop hook when the port returns something other than digests', async () => {
    const t = await turn(await journal(), 's1', 't1', always({ sessionCatalogDigests: () => ['not-a-digest'] }));
    await expect(t.stop()).rejects.toThrow('judgment_frame_session_catalog_digests_invalid');
  });
});

describe('A later turn of the same conversation may reuse the catalog digest', () => {
  async function secondTurnWithoutCatalog(judgmentFrame: JudgmentFramePort, secondSession = 's1') {
    const j = await journal();
    const first = await turn(j, 's1', 't1', judgmentFrame);
    await first.catalog();
    await first.read();
    await first.record();
    const firstStop = await first.stop();
    const second = await turn(j, secondSession, 't2', judgmentFrame);
    await second.read();
    await second.record();
    return { firstStop, second };
  }

  it('uses the digests of the other turns of this session from the journal by default', async () => {
    const { firstStop, second } = await secondTurnWithoutCatalog(always());
    expect(firstStop).toMatchObject({ completion_status: 'complete' });
    expect(await second.stop()).toMatchObject({ completion_status: 'complete' });
  });

  it('does not use a digest another conversation read', async () => {
    const { second } = await secondTurnWithoutCatalog(always(), 's2');
    expect(await second.stop()).toMatchObject({ block_kind: 'judgment_frame' });
  });

  it('uses the digests the adapter passes from the server instead of the journal', async () => {
    const shown: string[] = [];
    const port = always({ sessionCatalogDigests: () => shown });
    const { firstStop, second } = await secondTurnWithoutCatalog(port);
    expect(firstStop).toMatchObject({ completion_status: 'complete' });
    // The server has not seen the digest in this conversation: the journal is not consulted.
    expect(await second.stop()).toMatchObject({ block_kind: 'judgment_frame' });
    shown.push(catalogA);
    expect(await second.stop(true)).toMatchObject({ completion_status: 'complete' });
  });

  it('matches a turn that reads the catalog again against that catalog only', async () => {
    const j = await journal();
    const port = always({ sessionCatalogDigests: () => [catalogA] });
    const t = await turn(j, 's1', 't1', port);
    await t.catalog(catalogB);
    await t.read(catalogA);
    await t.record(catalogA);
    expect(await t.stop()).toMatchObject({ block_kind: 'judgment_frame' });
  });
});
