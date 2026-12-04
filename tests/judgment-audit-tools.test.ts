import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import {
  handleJudgmentAuditToolCall,
  judgmentAuditTools,
} from '../src/judgment-audit-tools.js';

const TURN_REF = `${'a'.repeat(64)}/${'b'.repeat(64)}`;
const PREFIX_LINES = [
  '🧠 判断参照: 「確認して」を参照 → 判断方針を確認 ✓',
  '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓',
];
const PREFIX = PREFIX_LINES.join('\n');

function hostAuditPayload(turnRef = TURN_REF): Record<string, unknown> {
  return {
    schema_version: 'brainbase-owner-audit-v1',
    turn_ref: turnRef,
    lines: PREFIX_LINES,
    prefix: PREFIX,
  };
}

describe('brainbase_judgment_audit_read', () => {
  it('passes a validated turn reference to the host audit port', async () => {
    const calls: string[] = [];
    const result = await handleJudgmentAuditToolCall(
      'brainbase_judgment_audit_read',
      { turn_ref: TURN_REF },
      { readAudit: async (turnRef) => {
        calls.push(turnRef);
        return hostAuditPayload();
      } },
    );
    assert.deepEqual(result, { status: 'ok', data: hostAuditPayload() });
    assert.deepEqual(calls, [TURN_REF]);
  });

  it('MCP公開一覧でread-onlyに分類し、入力schemaを厳密にする', () => {
    const tool = judgmentAuditTools.find((candidate) => candidate.name === 'brainbase_judgment_audit_read');
    assert.ok(tool);
    assert.equal(tool.annotations?.readOnlyHint, true);
    assert.equal(judgmentAuditTools[0].inputSchema.additionalProperties, false);
    assert.deepEqual(judgmentAuditTools[0].inputSchema.required, ['turn_ref']);
    assert.equal(
      (judgmentAuditTools[0].inputSchema.properties as Record<string, { pattern?: string }>).turn_ref.pattern,
      '^[a-f0-9]{64}/[a-f0-9]{64}$',
    );
  });

  it('descriptionは診断用のon-demand専用で、通常ターンの呼び出しを求めない', () => {
    const description = judgmentAuditTools[0].description ?? '';
    assert.ok(description.startsWith('Read-only'));
    assert.match(description, /On-demand diagnostic inspection only/u);
    assert.match(description, /do not call this in ordinary turns/u);
    assert.ok(description.includes('Do not paste or copy data.prefix'));
    assert.ok(description.includes('user-facing answer or chat body'));
    assert.ok(description.includes('Host-side projection'));
    assert.ok(!description.includes('After all business tools, call this immediately before'));
    assert.ok(!description.includes('If any business tool is used after this call'));
  });

  it('不正なturn_refや余分な入力をHostへ渡さない', async () => {
    const calls: string[] = [];
    const readAudit = async () => {
      calls.push('called');
      return hostAuditPayload();
    };
    const invalidArgs: Record<string, unknown>[] = [
      {},
      { turn_ref: `${'A'.repeat(64)}/${'b'.repeat(64)}` },
      { turn_ref: `${'a'.repeat(63)}/${'b'.repeat(64)}` },
      { turn_ref: `${'a'.repeat(64)}-${'b'.repeat(64)}` },
      { turn_ref: TURN_REF, extra: true },
    ];

    for (const args of invalidArgs) {
      const result = await handleJudgmentAuditToolCall('brainbase_judgment_audit_read', args, { readAudit });
      assert.equal(result?.status, 'error');
      assert.equal((result as { error?: { code?: string } }).error?.code, 'judgment_audit_input_invalid');
    }
    assert.deepEqual(calls, []);
  });

  it('Hostの未解決・不正応答を成功へ変換しない', async () => {
    const unavailable = await handleJudgmentAuditToolCall(
      'brainbase_judgment_audit_read',
      { turn_ref: TURN_REF },
      { readAudit: async () => { throw new Error('host unavailable'); } },
    );
    assert.equal(unavailable?.status, 'error');
    assert.equal((unavailable as { error?: { code?: string } }).error?.code, 'judgment_audit_unavailable');

    const invalidResponse = await handleJudgmentAuditToolCall(
      'brainbase_judgment_audit_read',
      { turn_ref: TURN_REF },
      { readAudit: async () => ({ ...hostAuditPayload(), prefix: '改変された監査行' }) },
    );
    assert.equal(invalidResponse?.status, 'error');
    assert.equal((invalidResponse as { error?: { code?: string } }).error?.code, 'judgment_audit_response_invalid');
  });

  it('他toolは処理しない', async () => {
    assert.equal(await handleJudgmentAuditToolCall('other', {}, { readAudit: async () => null }), null);
  });
});
