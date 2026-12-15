import { createHash } from 'node:crypto';
import Ajv from 'ajv';
import { describe, expect, it, vi } from 'vitest';
import {
  canonicalJson, computeJudgmentRequestDigest, handleJudgmentResolutionToolCall,
  handleJudgmentRepairToolCall, judgmentResolutionTools, resolveJudgmentBeforeModel,
} from '../src/judgment-resolution-tools.js';
import { normalizeJudgmentHostResult, runManagedJudgmentTurn } from '../src/judgment-host-contract.js';

const contextWithoutDigest = {
  schema_version: 'brainbase-conversation-context-v1',
  session_ref: 'a'.repeat(64),
  messages: [{ sequence: 0, turn_id: 'host-turn-mcp', role: 'user', phase: null, text: 'この文章の意味を説明して' }],
  prior_receipts: [],
  runtime: { host: 'codex', model: 'gpt-5', permission_mode: 'workspace-write', project_binding: 'brainbase' },
  instruction_bindings: [],
  completeness: 'complete',
};

const args = {
  request: 'この文章の意味を説明して',
  turn_id: 'host-turn-mcp',
  project_code: 'brainbase',
  conversation_context: {
    ...contextWithoutDigest,
    source_digest: createHash('sha256').update(canonicalJson(contextWithoutDigest)).digest('hex'),
  },
};

const classification = {
  intent: 'answer', domains: ['general'], action_kind: 'none', risk: 'low', confidence: 'confirmed', signals: [],
};

function receipt(overrides: Record<string, unknown> = {}, resolutionArgs: typeof args = args) {
  const value: Record<string, unknown> = {
    resolution_id: 'jr_mcp',
    resolved_at: '2026-08-07T00:00:00.000Z',
    turn_id: resolutionArgs.turn_id,
    session_ref: resolutionArgs.conversation_context.session_ref,
    request_digest: computeJudgmentRequestDigest(resolutionArgs),
    context_digest: createHash('sha256').update(canonicalJson(resolutionArgs.conversation_context)).digest('hex'),
    status: 'resolved',
    autonomy_decision: 'continue',
    autonomy_reason_code: 'routine_in_scope',
    allowed_runtime_escalation_reasons: [
      'irreversible_action', 'missing_authority', 'owner_value_choice',
      'required_input_unavailable', 'evidenced_terminal_blocker',
    ],
    autonomy_policy_ids: [],
    runtime_version: 'judgment-runtime-2.1.0',
    manifest_digest: 'b'.repeat(64),
    host_binding: { adapter_id: 'brainbase-mcp', adapter_version: '1', status: 'managed', enforcement_level: 'host_contract' },
    project_code: 'brainbase',
    classification,
    classification_evidence: { source: 'current_request', source_turn_ids: [resolutionArgs.turn_id], matcher_ids: ['intent:answer'] },
    classification_assurance: 'verified',
    reconciliation_reasons: [],
    selected_dag_ids: ['direct.v1'],
    applicable_policies: [],
    suppressed_policies: [],
    required_capabilities: [],
    active_nodes: ['entry', 'reconcile', 'goal', 'direct-answer', 'merge', 'receipt'],
    active_node_definitions: [
      ['entry', 'common'], ['reconcile', 'common'], ['goal', 'judgment'],
      ['direct-answer', 'judgment'], ['merge', 'common'], ['receipt', 'common'],
    ].map(([id, kind]) => ({ id, kind, instruction: `Execute ${id}.`, required_capability_template: null })),
    active_edges: [['entry', 'reconcile'], ['reconcile', 'goal'], ['goal', 'direct-answer'], ['direct-answer', 'merge'], ['merge', 'receipt']],
    unresolved: [],
    rationale: ['resolved'],
  };
  Object.assign(value, overrides);
  const planValue = { ...value };
  delete planValue.resolution_id;
  delete planValue.resolved_at;
  delete planValue.request_digest;
  delete planValue.plan_digest;
  value.plan_digest = createHash('sha256').update(canonicalJson(planValue)).digest('hex');
  if (Object.hasOwn(overrides, 'plan_digest')) value.plan_digest = overrides.plan_digest;
  return value;
}

const scope = { project_codes: ['brainbase'] };
const binding = { bindingSecret: 'test-secret', adapterId: 'brainbase-mcp', adapterVersion: '1' };

describe('judgment resolution ports', () => {
  it('advertises both read domains and rejects unknown domains in the MCP input schema', () => {
    const tool = judgmentResolutionTools.find(({ name }) => name === 'brainbase_resolve_turn');
    if (!tool) throw new Error('missing brainbase_resolve_turn tool');
    const validate = new Ajv({ strict: false }).compile(tool.inputSchema);

    expect(validate({
      turn_ref: `${'a'.repeat(64)}/${'b'.repeat(64)}`,
      model_interpretation: {
        ...classification, domains: ['judgment_history', 'personal_knowledge'], action_kind: 'read',
      },
    })).toBe(true);
    expect(validate({
      turn_ref: `${'a'.repeat(64)}/${'b'.repeat(64)}`,
      model_interpretation: { ...classification, domains: ['unknown_domain'], action_kind: 'read' },
    })).toBe(false);
    expect(validate.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ instancePath: '/model_interpretation/domains/0', keyword: 'enum' }),
    ]));
  });

  it('binds the host-owned turn input and only adopts a verified receipt', async () => {
    const turnRef = `${'a'.repeat(64)}/${'b'.repeat(64)}`;
    const readTurnInput = vi.fn(async () => args);
    const resolve = vi.fn(async (input, headers) => {
      expect(headers['x-brainbase-judgment-request-digest']).toBe(computeJudgmentRequestDigest(input));
      return { status: 'ok' as const, scope, data: receipt({}, input) };
    });
    const result = await handleJudgmentResolutionToolCall(
      'brainbase_resolve_turn', { turn_ref: turnRef, model_interpretation: {} },
      { ...binding, resolve, readTurnInput },
    );
    expect(readTurnInput).toHaveBeenCalledWith(turnRef);
    expect(result?.status).toBe('ok');
    if (result === null) throw new Error('missing resolution result');
    const turn = await runManagedJudgmentTurn({
      resolve: async () => normalizeJudgmentHostResult(result),
      continueTurn: ({ activeNodeDefinitions }) => activeNodeDefinitions.length,
    });
    expect(turn).toMatchObject({ execution_status: 'continued', output: 6 });
  });

  it.each([
    { kinds: ['philosophy', 'objective', 'model', 'constraint'], valid: true },
    { kinds: ['philosophy', 'objective', 'model'], valid: true },
    { kinds: ['philosophy', 'objective', 'constraint'], valid: false },
    { kinds: ['philosophy', 'objective', 'constraint', 'model'], valid: false },
    { kinds: ['philosophy', 'objective', 'model', 'model'], valid: false },
    { kinds: ['philosophy', 'objective', 'model', 'constraint', 'extra'], valid: false },
  ])('checks the exact ordered frame kinds in a receipt: $kinds', async ({ kinds, valid }) => {
    const required_capabilities = [{
      capability: 'judgment.frame', status: 'required', receipt_required: true,
      input: { project_code: args.project_code, kinds },
    }];
    const data = receipt({ required_capabilities });
    const resolve = async () => ({ status: 'ok' as const, scope, data });
    const result = await resolveJudgmentBeforeModel(args, { ...binding, resolve, clientCapabilities: ['judgment.frame'] });
    if (valid) {
      expect(result).toMatchObject({ status: 'ok', data: { required_capabilities, plan_digest: data.plan_digest } });
    } else {
      expect(result).toMatchObject({ status: 'error', error: { code: 'brainbase_api_response_invalid' } });
    }
  });

  it('fails closed when the transport returns a mismatched receipt', async () => {
    const resolve = async () => ({ status: 'ok' as const, scope, data: receipt({ plan_digest: '0'.repeat(64) }) });
    const result = await resolveJudgmentBeforeModel(args, { ...binding, resolve });
    expect(result).toMatchObject({ status: 'error', error: { code: 'brainbase_api_response_invalid' } });
  });

  it('validates repair output against the requested turn and repair id', async () => {
    const turnRef = `${'a'.repeat(64)}/${'b'.repeat(64)}`;
    const repairId = `r-${'c'.repeat(16)}`;
    const data = { schema_version: 'brainbase-judgment-repair-v1', turn_ref: turnRef, repair_id: repairId, stop_attempt: 1, instruction: 'Read the receipt.' };
    const readRepair = vi.fn(async () => data);
    const result = await handleJudgmentRepairToolCall(
      'brainbase_judgment_repair_read', { turn_ref: turnRef, repair_id: repairId }, { readRepair },
    );
    expect(readRepair).toHaveBeenCalledWith(turnRef, repairId);
    expect(result).toEqual({ status: 'ok', data });
  });
});
