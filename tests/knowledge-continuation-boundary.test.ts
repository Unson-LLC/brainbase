import { describe, it, expect } from 'vitest';
import {
  cancelKnowledgeLookup,
  createKnowledgeLookup,
  isKnowledgeLookupTerminal,
  knowledgeLookupContext,
  prepareKnowledgeAction,
  recordKnowledgeResult,
  stopKnowledgeLookup,
  type KnowledgeLookupLimitOverrides,
  type KnowledgeLookupState,
} from '../src/knowledge-continuation.js';

// Boundary cases where a lookup has no continuation left: terminal states,
// exhausted budgets, results without a matching reservation, and empty
// results. Each case checks the returned value and that no further retrieval
// is reserved. Everything runs on in-memory states; no tool is called.

const FIELD = 'environments.production.endpoint';

const create = (limits: KnowledgeLookupLimitOverrides = {}): KnowledgeLookupState =>
  createKnowledgeLookup({ lookupId: 'lookup-boundary', question: 'Example endpoint?', now: 0, limits });

const input = (
  s: KnowledgeLookupState,
  nextAction: Record<string, unknown> = { kind: 'search', query: 'Example' },
  extra: Record<string, unknown> = {},
) => ({
  question: s.question,
  target_hint: 'Example',
  lookup_id: s.lookup_id,
  revision: s.revision,
  required_fields: [FIELD],
  next_action: nextAction,
  ...extra,
});

const replan = (s: KnowledgeLookupState, query: string) =>
  input(s, { kind: 'search', query }, { assessment: 'insufficient', why_different: `Search ${query}` });

const result = (outcome: string, data: Record<string, unknown> = {}) => ({
  status: 'ok',
  data: { outcome, references: [], searched_scope: { project_codes: ['example'] }, ...data },
});

function attempt(
  s: KnowledgeLookupState,
  i: Record<string, unknown>,
  r: unknown,
  id: string,
  now = 1,
): KnowledgeLookupState {
  const decision = prepareKnowledgeAction(s, i, id, now);
  expect(decision.allowed).toBe(true);
  return recordKnowledgeResult(decision.state, i, r, id, now + 1);
}

const hostState = (s: KnowledgeLookupState): Record<string, unknown> => {
  const match = /^知識取得のHost状態: (.*)$/m.exec(knowledgeLookupContext(s));
  expect(match).not.toBeNull();
  return JSON.parse(match![1]);
};

describe('isKnowledgeLookupTerminal when no lookup or no continuation exists', () => {
  it('returns false for a missing state instead of throwing', () => {
    expect(isKnowledgeLookupTerminal(null)).toBe(false);
    expect(isKnowledgeLookupTerminal(undefined)).toBe(false);
  });

  it('is true exactly for the four terminal statuses', () => {
    for (const status of ['satisfied', 'unresolved', 'needs_user_input', 'cancelled'] as const) {
      expect(isKnowledgeLookupTerminal({ status })).toBe(true);
    }
    for (const status of ['resolving', 'retrieving', 'retry_pending', 'awaiting_replan'] as const) {
      expect(isKnowledgeLookupTerminal({ status })).toBe(false);
    }
  });
});

describe('a terminal lookup reserves no further retrieval', () => {
  it('falls back to the status as the reason when no termination_reason was recorded', () => {
    const base = create();
    const terminal: KnowledgeLookupState = { ...base, status: 'needs_user_input' };
    const decision = prepareKnowledgeAction(terminal, input(terminal), 'after-terminal', 1);
    expect(decision).toMatchObject({ allowed: false, reason: 'needs_user_input' });
    expect(decision.state.pending).toBeNull();
    expect(decision.state.required_fields).toBeNull();
    expect(decision.state.retrieval_started_at).toBeNull();
  });

  it('does not count the refused plan, bump the revision or mutate the given state', () => {
    const cancelled = cancelKnowledgeLookup(create());
    const snapshot = structuredClone(cancelled);
    const decision = prepareKnowledgeAction(cancelled, input(cancelled), 'after-cancel', 1);
    expect(decision).toMatchObject({ allowed: false, reason: 'user_cancelled' });
    expect(decision.state.rejected_plans).toBe(0);
    expect(decision.state.revision).toBe(0);
    expect(decision.state).toEqual(snapshot);
    expect(decision.state).not.toBe(cancelled);
    expect(cancelled).toEqual(snapshot);
  });

  it('lets Stop pass without counting a stop request', () => {
    const cancelled = cancelKnowledgeLookup(create());
    const stopped = stopKnowledgeLookup(cancelled, 1);
    expect(stopped.block).toBe(false);
    expect(stopped.state.stop_requests).toBe(0);
    expect(stopped.state.status).toBe('cancelled');
  });
});

describe('an exhausted budget ends the lookup without another retrieval', () => {
  it('refuses the next retrieval once the attempt budget is used up', () => {
    let s = create({ attempts: 1 });
    s = attempt(s, input(s), result('empty'), 'only-call');
    expect(s.status).toBe('awaiting_replan');

    const decision = prepareKnowledgeAction(s, replan(s, 'Example service'), 'over-budget', 3);
    expect(decision).toMatchObject({ allowed: false, reason: 'retrieval_budget_exhausted' });
    expect(decision.state.status).toBe('unresolved');
    expect(decision.state.termination_reason).toBe('retrieval_budget_exhausted');
    expect(decision.state.pending).toBeNull();
    expect(decision.state.attempts).toHaveLength(1);
    expect(decision.state.replans).toBe(0);

    const host = hostState(decision.state);
    expect(host).toMatchObject({ remaining_attempts: 0, absence_confirmed: false, retrieval_phase: 'attempted' });
  });

  it('refuses a replan beyond the replan budget and keeps the attempts it already made', () => {
    let s = create({ replans: 1 });
    s = attempt(s, input(s), result('empty'), 'call-1');
    s = attempt(s, replan(s, 'Example service'), result('empty'), 'call-2', 3);
    expect(s.replans).toBe(1);

    const decision = prepareKnowledgeAction(s, replan(s, 'Example app'), 'call-3', 5);
    expect(decision).toMatchObject({ allowed: false, reason: 'replan_budget_exhausted' });
    expect(decision.state.status).toBe('unresolved');
    expect(decision.state.pending).toBeNull();
    expect(decision.state.attempts.map((a) => a.attempt_id)).toEqual(['call-1', 'call-2']);
    expect(hostState(decision.state)).toMatchObject({ remaining_replans: 0, absence_confirmed: false });
  });
});

describe('a result without a matching reservation changes nothing', () => {
  it('ignores a result when nothing is pending', () => {
    let s = create();
    s = attempt(s, input(s), result('empty'), 'call-1');
    const snapshot = structuredClone(s);
    const next = recordKnowledgeResult(s, input(s), result('retrieved'), 'never-reserved', 3);
    expect(next).toEqual(snapshot);
    expect(next).not.toBe(s);
  });

  it('ignores a result for another tool use or for different input while a retrieval is pending', () => {
    const s = create();
    const i = input(s);
    const reserved = prepareKnowledgeAction(s, i, 'reserved', 1).state;

    const otherId = recordKnowledgeResult(reserved, i, result('retrieved'), 'someone-else', 2);
    expect(otherId).toEqual(reserved);

    const otherInput = recordKnowledgeResult(reserved, input(s, { kind: 'search', query: 'Other' }), result('retrieved'), 'reserved', 2);
    expect(otherInput).toEqual(reserved);
    expect(otherInput.pending?.tool_use_id).toBe('reserved');
    expect(otherInput.attempts).toHaveLength(0);
  });
});

describe('an empty result is not treated as confirmed absence', () => {
  it('keeps the lookup open, defaults missing fields to the required fields and asks for a changed read', () => {
    let s = create();
    const i = input(s);
    const decision = prepareKnowledgeAction(s, i, 'empty-call', 1);
    const r = { status: 'ok', data: { outcome: 'empty', searched_scope: { project_codes: ['example'] } } };
    s = recordKnowledgeResult(decision.state, i, r, 'empty-call', 2);

    expect(s.status).toBe('awaiting_replan');
    expect(isKnowledgeLookupTerminal(s)).toBe(false);
    expect(s.termination_reason).toBeUndefined();
    expect(s.attempts[0]).toMatchObject({ outcome: 'empty', references: [], missing_fields: [FIELD] });
    expect(s.absence_confirmed).toBe(false);

    const context = knowledgeLookupContext(s);
    expect(context).toContain('brainbase_knowledge_lookupを実行してください');
    expect(hostState(s)).toMatchObject({ remaining_attempts: 7, absence_confirmed: false });
  });
});

describe('context for a lookup with no continuation', () => {
  it('tells the model to report an unresolved end as unknown, not as absence, and stops asking for lookups', () => {
    const cancelled = cancelKnowledgeLookup(create());
    const context = knowledgeLookupContext(cancelled);
    expect(context).toContain('取得は未確認のまま終了しました。不存在や成功とせず');
    expect(context).not.toContain('brainbase_knowledge_lookupを実行してください');
    expect(hostState(cancelled)).toMatchObject({
      status: 'cancelled',
      termination_reason: 'user_cancelled',
      retrieval_phase: 'not_started',
      remaining_attempts: 8,
      remaining_replans: 4,
    });
  });

  it('always reports absence_confirmed as false, even if a stored state claims otherwise', () => {
    const tampered: KnowledgeLookupState = { ...create(), absence_confirmed: true } as unknown as KnowledgeLookupState;
    expect(hostState(tampered).absence_confirmed).toBe(false);
  });

  it('never reports negative remaining budgets for an over-used stored state', () => {
    const overUsed: KnowledgeLookupState = {
      ...create({ attempts: 1, replans: 1 }),
      replans: 3,
      attempts: [
        { attempt_id: 'a', outcome: 'empty', references: [], searched_scope: {}, missing_fields: [FIELD] },
        { attempt_id: 'b', outcome: 'empty', references: [], searched_scope: {}, missing_fields: [FIELD] },
      ],
    };
    expect(hostState(overUsed)).toMatchObject({ remaining_attempts: 0, remaining_replans: 0 });
  });
});
