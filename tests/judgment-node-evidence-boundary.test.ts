import { describe, expect, it } from 'vitest';

import {
  evaluateJudgmentNodeEvidence,
  isSuccessfulJudgmentEvidenceEvent,
  judgmentNodeEvidenceNodeIds,
  normalizeJudgmentNodeResult
} from '../src/judgment-node-evidence.js';

// Boundary cases that tell an absent evidence field apart from an empty one.
// Existing suites already cover: an empty `unknowns` with `insufficient`,
// duplicate entries, an empty `evidence_tool_use_ids` on `problem-frame`,
// `active_node_definitions: []`, and every `previous_result_tool_use_id`
// shape.  This file only adds the branches those suites do not reach.

const baseResult = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema_version: 'brainbase-judgment-node-result-v1',
  node_id: 'problem-frame',
  status: 'supported',
  finding: 'The question is bounded.',
  evidence_fit: 'The earlier inspection directly covers the question.',
  unknowns: [],
  evidence_tool_use_ids: ['work-1'],
  previous_result_tool_use_id: null,
  next_action: 'Continue to observe.',
  ...overrides
});

const without = (key: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => {
  const copy = baseResult(overrides);
  delete copy[key];
  return copy;
};

const node = (id: string) => ({
  id,
  kind: 'judgment',
  instruction: `Execute ${id}.`,
  required_capability_template: null,
  execution_contract: 'judgment-node-evidence-v1'
});

const receipt = (...ids: string[]) => ({ active_node_definitions: ids.map(node) });

const event = (toolUseId: string, eventSequence: number, overrides: Record<string, unknown> = {}) => ({
  event_kind: 'execution',
  success: true,
  tool_name: 'mcp__example__inspect',
  tool_use_id: toolUseId,
  event_sequence: eventSequence,
  safe_metadata: {},
  ...overrides
});

const nodeEvent = (toolUseId: string, eventSequence: number, result: unknown) => event(toolUseId, eventSequence, {
  event_kind: 'node_evidence',
  tool_name: 'mcp__brainbase__brainbase_judgment_node_record',
  safe_metadata: { node_result: result }
});

const EVIDENCE_ACTION = 'この段階の結論に対応する、先に実行した成功済み業務tool_use_idを記録して再評価してください。';

describe('normalizeJudgmentNodeResult: absent versus empty evidence arrays', () => {
  it('keeps an explicit empty evidence_tool_use_ids array as [] instead of dropping the result', () => {
    const normalized = normalizeJudgmentNodeResult(baseResult({ evidence_tool_use_ids: [] }));
    expect(normalized).not.toBeNull();
    expect(normalized?.evidence_tool_use_ids).toEqual([]);
    expect(normalized?.unknowns).toEqual([]);
  });

  it.each(['unknowns', 'evidence_tool_use_ids'])('rejects a result whose %s key is omitted', (key) => {
    expect(normalizeJudgmentNodeResult(without(key))).toBeNull();
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'work-1'],
    ['an object', { 0: 'work-1' }]
  ])('rejects %s in place of the evidence arrays', (_label, value) => {
    expect(normalizeJudgmentNodeResult(baseResult({ unknowns: value }))).toBeNull();
    expect(normalizeJudgmentNodeResult(baseResult({ evidence_tool_use_ids: value }))).toBeNull();
  });

  it('rejects arrays whose entries are empty, blank or not strings, rather than filtering them out', () => {
    for (const entries of [[''], ['   '], ['\u0000\t'], [null], [42], ['work-1', '']]) {
      expect(normalizeJudgmentNodeResult(baseResult({ evidence_tool_use_ids: entries }))).toBeNull();
      expect(normalizeJudgmentNodeResult(baseResult({ unknowns: entries }))).toBeNull();
    }
  });

  it('trims entries and treats entries equal after whitespace collapsing as duplicates', () => {
    expect(normalizeJudgmentNodeResult(baseResult({ evidence_tool_use_ids: ['  work-1  '] }))?.evidence_tool_use_ids)
      .toEqual(['work-1']);
    expect(normalizeJudgmentNodeResult(baseResult({ evidence_tool_use_ids: ['work-1', ' work-1 '] }))).toBeNull();
    expect(normalizeJudgmentNodeResult(baseResult({ unknowns: ['a  b', 'a b'] }))).toBeNull();
  });

  it('accepts 24 entries and rejects 25', () => {
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `work-${index}`);
    expect(normalizeJudgmentNodeResult(baseResult({ evidence_tool_use_ids: ids(24) }))?.evidence_tool_use_ids)
      .toHaveLength(24);
    expect(normalizeJudgmentNodeResult(baseResult({ evidence_tool_use_ids: ids(25) }))).toBeNull();
    expect(normalizeJudgmentNodeResult(baseResult({ unknowns: ids(25) }))).toBeNull();
  });

  it('rejects a result without schema_version even when every other key is present', () => {
    expect(normalizeJudgmentNodeResult(without('schema_version'))).toBeNull();
  });
});

describe('evaluateJudgmentNodeEvidence: absent versus empty inputs', () => {
  it.each([
    ['a missing receipt', undefined],
    ['a null receipt', null],
    ['a receipt without active_node_definitions', {}],
    ['a non-array active_node_definitions', { active_node_definitions: node('observe') }]
  ])('treats %s like an empty node list (not_required)', (_label, value) => {
    expect(judgmentNodeEvidenceNodeIds(value)).toEqual([]);
    expect(evaluateJudgmentNodeEvidence([], value)).toEqual({
      required: false, ready: true, status: 'not_required', next_node: null, next_action: null, results: []
    });
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an object', { 0: event('work-1', 1) }],
    ['an empty array', []]
  ])('reports missing for the first node when events are %s', (_label, events) => {
    expect(evaluateJudgmentNodeEvidence(events, receipt('problem-frame', 'observe'))).toEqual({
      required: true,
      ready: false,
      status: 'missing',
      next_node: 'problem-frame',
      next_action: '実行: Execute problem-frame.。完了後にこの段階の判断結果を記録してください。',
      results: []
    });
  });

  it('reports missing, not invalid, when a node event has no usable node_result', () => {
    const { safe_metadata: _omitted, ...withoutMetadata } = nodeEvent('node-a', 2, baseResult());
    for (const nodeEvidenceEvent of [
      withoutMetadata,
      event('node-b', 2, { event_kind: 'node_evidence', safe_metadata: {} }),
      nodeEvent('node-c', 2, null),
      nodeEvent('node-d', 2, without('evidence_tool_use_ids'))
    ]) {
      expect(evaluateJudgmentNodeEvidence([event('work-1', 1), nodeEvidenceEvent], receipt('problem-frame')))
        .toMatchObject({ ready: false, status: 'missing', next_node: 'problem-frame', results: [] });
    }
  });

  it('rejects an empty evidence array on a supported downstream node', () => {
    const evaluation = evaluateJudgmentNodeEvidence([
      event('work-1', 1),
      nodeEvent('node-problem', 2, baseResult()),
      nodeEvent('node-observe', 3, baseResult({
        node_id: 'observe', previous_result_tool_use_id: 'node-problem', evidence_tool_use_ids: []
      }))
    ], receipt('problem-frame', 'observe'));
    expect(evaluation).toMatchObject({
      required: true, ready: false, status: 'invalid', next_node: 'observe', next_action: EVIDENCE_ACTION
    });
    expect(evaluation.results.map((entry) => [entry.node_id, entry.status, entry.evidence_tool_use_ids])).toEqual([
      ['problem-frame', 'supported', ['work-1']],
      ['observe', 'invalid', []]
    ]);
  });

  it('lets an insufficient downstream node record an empty evidence array and stops there as insufficient', () => {
    const evaluation = evaluateJudgmentNodeEvidence([
      event('work-1', 1),
      nodeEvent('node-problem', 2, baseResult()),
      nodeEvent('node-observe', 3, baseResult({
        node_id: 'observe',
        status: 'insufficient',
        unknowns: ['No observation has been made yet.'],
        evidence_tool_use_ids: [],
        previous_result_tool_use_id: 'node-problem',
        next_action: 'Run the first observation.'
      }))
    ], receipt('problem-frame', 'observe'));
    expect(evaluation).toMatchObject({
      required: true, ready: false, status: 'insufficient', next_node: 'observe', next_action: 'Run the first observation.'
    });
    expect(evaluation.results.at(-1)).toMatchObject({ node_id: 'observe', status: 'insufficient', evidence_tool_use_ids: [] });
  });

  it('rejects an evidence id that no event in the turn carries', () => {
    expect(evaluateJudgmentNodeEvidence([
      nodeEvent('node-problem', 2, baseResult({ evidence_tool_use_ids: ['work-absent'] }))
    ], receipt('problem-frame'))).toMatchObject({
      ready: false, status: 'invalid', next_node: 'problem-frame', next_action: EVIDENCE_ACTION
    });
  });

  it('keeps a problem-frame retry with an empty evidence array insufficient after an insufficient result', () => {
    const evaluation = evaluateJudgmentNodeEvidence([
      nodeEvent('first', 1, baseResult({
        status: 'insufficient', unknowns: ['Scope is unclear.'], evidence_tool_use_ids: [], next_action: 'Clarify scope.'
      })),
      nodeEvent('retry', 2, baseResult({ evidence_tool_use_ids: [] }))
    ], receipt('problem-frame'));
    expect(evaluation).toMatchObject({
      ready: false,
      status: 'insufficient',
      next_node: 'problem-frame',
      next_action: '不足した根拠を追加取得して problem-frame を再評価してください。'
    });
    expect(evaluation.results[0]).toMatchObject({ tool_use_id: 'retry', status: 'insufficient', evidence_tool_use_ids: [] });
  });
});

describe('isSuccessfulJudgmentEvidenceEvent: absent versus empty retrieval metadata', () => {
  it('accepts a business event without safe_metadata, with an empty one, or with a non-object one', () => {
    const { safe_metadata: _omitted, ...withoutMetadata } = event('work-1', 1);
    expect(isSuccessfulJudgmentEvidenceEvent(withoutMetadata)).toBe(true);
    expect(isSuccessfulJudgmentEvidenceEvent(event('work-1', 1, { safe_metadata: {} }))).toBe(true);
    expect(isSuccessfulJudgmentEvidenceEvent(event('work-1', 1, { safe_metadata: null }))).toBe(true);
    expect(isSuccessfulJudgmentEvidenceEvent(event('work-1', 1, { safe_metadata: [] }))).toBe(true);
  });

  it('separates an absent retrieval outcome from an empty retrieval', () => {
    const withMetadata = (safeMetadata: Record<string, unknown>) => event('work-1', 1, { safe_metadata: safeMetadata });
    expect(isSuccessfulJudgmentEvidenceEvent(withMetadata({ retrieval_outcome: undefined }))).toBe(true);
    expect(isSuccessfulJudgmentEvidenceEvent(withMetadata({ retrieval_outcome: 'result' }))).toBe(true);
    expect(isSuccessfulJudgmentEvidenceEvent(withMetadata({ retrieval_outcome: '' }))).toBe(false);
    expect(isSuccessfulJudgmentEvidenceEvent(withMetadata({ retrieval_outcome: 'empty' }))).toBe(false);
  });

  it('checks retrieval_evidence.status only when retrieval_evidence is an object', () => {
    const withEvidence = (retrievalEvidence: unknown) => event('work-1', 1, {
      safe_metadata: { retrieval_evidence: retrievalEvidence }
    });
    expect(isSuccessfulJudgmentEvidenceEvent(withEvidence({ status: 'retrieved' }))).toBe(true);
    expect(isSuccessfulJudgmentEvidenceEvent(withEvidence({}))).toBe(false);
    expect(isSuccessfulJudgmentEvidenceEvent(withEvidence({ status: 'empty' }))).toBe(false);
    expect(isSuccessfulJudgmentEvidenceEvent(withEvidence(null))).toBe(true);
    expect(isSuccessfulJudgmentEvidenceEvent(withEvidence([]))).toBe(true);
  });

  it('rejects an event whose tool_use_id is missing or blank', () => {
    const { tool_use_id: _omitted, ...withoutId } = event('work-1', 1);
    expect(isSuccessfulJudgmentEvidenceEvent(withoutId)).toBe(false);
    expect(isSuccessfulJudgmentEvidenceEvent(event('', 1))).toBe(false);
    expect(isSuccessfulJudgmentEvidenceEvent(event('   ', 1))).toBe(false);
  });
});
