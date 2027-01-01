import { args, classification, receipt } from './helpers/judgment-resolution-fixture.js';
import Ajv from 'ajv';
import { describe, expect, it, vi } from 'vitest';
import {
  computeJudgmentRequestDigest, handleJudgmentResolutionToolCall,
  handleJudgmentRepairToolCall, judgmentResolutionTools, resolveJudgmentBeforeModel,
} from '../src/judgment-resolution-tools.js';
import { normalizeJudgmentHostResult, runManagedJudgmentTurn } from '../src/judgment-host-contract.js';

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
