import { describe, expect, it } from 'vitest';
import {
  SESSION_MINI_WORLD_MODEL_SCHEMA_VERSION_V2,
  SESSION_WM_GROUNDING_SANITIZER_VERSION_V21,
  WM_V2_LIMITS,
  parseSessionMiniWorldModelV2,
  renderSessionMiniWorldModelPinV2,
  toLearningCandidateEvidenceDraftFromSessionWMV2,
  type SessionMiniWorldModelV2,
} from '../src/judgment-session-world-model.js';

// Boundary cases where a session holds only part of its information.
// Pure functions only: no file system, no network, and an in-memory credential stub.

const HEADER = '[Session Mini World Model v2（不変制約保護・作業前提ピン留め・巻き戻し禁止）]';
const noCredential = (_text: string): boolean => false;

function emptyState(overrides: Partial<SessionMiniWorldModelV2> = {}): SessionMiniWorldModelV2 {
  return {
    schema_version: SESSION_MINI_WORLD_MODEL_SCHEMA_VERSION_V2,
    session_ref: 'session-partial-1',
    turn_sequence: 3,
    updated_after_turn_id: 'turn-3',
    updated_at: '2026-12-01T00:00:00.000Z',
    steelman_thesis: '',
    invariant_constraints: [],
    superseded_edges: [],
    confirmed_edges: [],
    open_edges: [],
    separated_normative_questions: [],
    rejected_false_premises: [],
    ...overrides,
  };
}

function pinLines(pin: string | null): string[] {
  expect(pin).not.toBeNull();
  return pin!.split('\n');
}

describe('renderSessionMiniWorldModelPinV2 with partial session information', () => {
  it('renders a single open edge with empty JSON arrays for the always-shown buckets and omits the optional lines', () => {
    const lines = pinLines(
      renderSessionMiniWorldModelPinV2(emptyState({ open_edges: ['負荷試験の結果は未取得'] }), noCredential),
    );
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe(HEADER);
    expect(lines.slice(1, 5)).toEqual([
      '- invariant_constraints: []',
      '- confirmed_edges: []',
      '- open_edges: ["負荷試験の結果は未取得"]',
      '- rejected_false_premises: []',
    ]);
    expect(lines[5]!.startsWith('※ invariant_constraints は厳守し')).toBe(true);
    expect(lines.some((line) => line.startsWith('- Steelman 幹:'))).toBe(false);
    expect(lines.some((line) => line.startsWith('- superseded_edges:'))).toBe(false);
    expect(lines.some((line) => line.startsWith('- separated_normative:'))).toBe(false);
  });

  it('renders a thesis-only state with the Steelman line right after the header', () => {
    const lines = pinLines(
      renderSessionMiniWorldModelPinV2(emptyState({ steelman_thesis: '  段階移行を評価中  ' }), noCredential),
    );
    expect(lines.slice(0, 6)).toEqual([
      HEADER,
      '- Steelman 幹: 段階移行を評価中',
      '- invariant_constraints: []',
      '- confirmed_edges: []',
      '- open_edges: []',
      '- rejected_false_premises: []',
    ]);
    expect(lines).toHaveLength(7);
  });

  it('shows superseded_edges and separated_normative lines only when those buckets survive sanitization, in fixed order', () => {
    const lines = pinLines(
      renderSessionMiniWorldModelPinV2(
        emptyState({
          superseded_edges: ['旧仮説→新仮説(eval-1)'],
          separated_normative_questions: ['速度と安定の重みは経営判断'],
        }),
        noCredential,
      ),
    );
    expect(lines.slice(1, 7)).toEqual([
      '- invariant_constraints: []',
      '- confirmed_edges: []',
      '- superseded_edges: ["旧仮説→新仮説(eval-1)"]',
      '- open_edges: []',
      '- separated_normative: ["速度と安定の重みは経営判断"]',
      '- rejected_false_premises: []',
    ]);

    // A bucket whose only item is blank after trimming is treated as absent.
    const blankOnly = renderSessionMiniWorldModelPinV2(
      emptyState({ superseded_edges: ['   '], separated_normative_questions: ['\t'], confirmed_edges: ['確認済みA'] }),
      noCredential,
    );
    expect(blankOnly).not.toContain('- superseded_edges:');
    expect(blankOnly).not.toContain('- separated_normative:');
    expect(blankOnly).toContain('- confirmed_edges: ["確認済みA"]');
  });

  it('returns null when only blank, whitespace or control-character values are present', () => {
    expect(
      renderSessionMiniWorldModelPinV2(
        emptyState({
          steelman_thesis: ' \u0001 ',
          invariant_constraints: ['  '],
          open_edges: ['\u0007\u0008'],
          rejected_false_premises: [''],
        }),
        noCredential,
      ),
    ).toBeNull();
  });

  it('clips, de-duplicates and caps the items of a single bucket while keeping their input order', () => {
    const long = 'あ'.repeat(WM_V2_LIMITS.MAX_ITEM_CHARS + 5);
    const pin = renderSessionMiniWorldModelPinV2(
      emptyState({
        confirmed_edges: ['A', ' A ', 'B\nC', long, 'D', 'E'],
      }),
      noCredential,
    );
    const line = pinLines(pin).find((entry) => entry.startsWith('- confirmed_edges: '))!;
    const items = JSON.parse(line.slice('- confirmed_edges: '.length)) as string[];
    expect(items).toEqual(['A', 'B C', `${'あ'.repeat(WM_V2_LIMITS.MAX_ITEM_CHARS - 1)}…`, 'D']);
    expect(items).toHaveLength(WM_V2_LIMITS.MAX_PIN_ITEMS);
    expect([...items[2]!]).toHaveLength(WM_V2_LIMITS.MAX_ITEM_CHARS);
  });

  it('uses the bucket-specific limits for invariant and superseded items', () => {
    const pin = renderSessionMiniWorldModelPinV2(
      emptyState({
        invariant_constraints: ['I1', 'I2', 'I3', 'I4', 'い'.repeat(WM_V2_LIMITS.MAX_INVARIANT_CHARS + 1)],
        superseded_edges: ['S1', 'S2', 'S3'],
      }),
      noCredential,
    );
    const lines = pinLines(pin);
    expect(lines).toContain('- invariant_constraints: ["I1","I2","I3"]');
    expect(lines).toContain('- superseded_edges: ["S1","S2"]');
  });

  it('drops only the items the injected credential check rejects and keeps the remaining partial content', () => {
    const containsCredential = (text: string): boolean => text.includes('SECRET');
    const pin = renderSessionMiniWorldModelPinV2(
      emptyState({
        steelman_thesis: 'SECRET を含む幹',
        invariant_constraints: ['SECRET-INV'],
        open_edges: ['SECRET-OPEN', '未観測のレイテンシ'],
      }),
      containsCredential,
    );
    const lines = pinLines(pin);
    expect(lines.some((line) => line.startsWith('- Steelman 幹:'))).toBe(false);
    expect(lines).toContain('- invariant_constraints: []');
    expect(lines).toContain('- open_edges: ["未観測のレイテンシ"]');
    expect(pin).not.toContain('SECRET');
  });

  it('does not mutate the input state while projecting it', () => {
    const state = emptyState({
      steelman_thesis: '  幹  ',
      confirmed_edges: ['X', 'X', 'Y'],
      open_edges: ['O'],
    });
    const snapshot = JSON.parse(JSON.stringify(state)) as unknown;
    renderSessionMiniWorldModelPinV2(state, noCredential);
    expect(state).toEqual(snapshot);
  });
});

describe('parseSessionMiniWorldModelV2 with partial session information', () => {
  it('omits absent optional fields instead of setting them to undefined, and drops unknown keys', () => {
    const parsed = parseSessionMiniWorldModelV2({ ...emptyState(), extra_field: 'ignored' });
    expect(parsed).not.toBeNull();
    expect(Object.keys(parsed!).sort()).toEqual([
      'confirmed_edges',
      'invariant_constraints',
      'open_edges',
      'rejected_false_premises',
      'schema_version',
      'separated_normative_questions',
      'session_ref',
      'steelman_thesis',
      'superseded_edges',
      'turn_sequence',
      'updated_after_turn_id',
      'updated_at',
    ]);
    expect(parsed).not.toHaveProperty('referenced_refutation_ids');
    expect(parsed).not.toHaveProperty('referenced_eval_ids');
    expect(parsed).not.toHaveProperty('grounding_sanitizer_version');
  });

  it('keeps present optional fields, including empty id arrays and the v2.1 marker, as given', () => {
    const parsed = parseSessionMiniWorldModelV2({
      ...emptyState(),
      referenced_refutation_ids: [],
      referenced_eval_ids: ['eval-7'],
      grounding_sanitizer_version: SESSION_WM_GROUNDING_SANITIZER_VERSION_V21,
    });
    expect(parsed).toMatchObject({
      referenced_refutation_ids: [],
      referenced_eval_ids: ['eval-7'],
      grounding_sanitizer_version: 'v2.1',
    });
  });

  it('preserves item text verbatim (no trim, clip or dedupe) and returns copies detached from the input arrays', () => {
    const open = ['  前後に空白  ', '  前後に空白  ', 'x'.repeat(200)];
    const input = { ...emptyState({ steelman_thesis: '  幹  ' }), open_edges: open };
    const parsed = parseSessionMiniWorldModelV2(input)!;
    expect(parsed.steelman_thesis).toBe('  幹  ');
    expect(parsed.open_edges).toEqual(['  前後に空白  ', '  前後に空白  ', 'x'.repeat(200)]);
    expect(parsed.open_edges).not.toBe(open);
    open.push('later');
    expect(parsed.open_edges).toHaveLength(3);
  });

  it('accepts an empty thesis but rejects a state missing any one required bucket', () => {
    expect(parseSessionMiniWorldModelV2(emptyState())).not.toBeNull();
    const buckets = [
      'invariant_constraints',
      'superseded_edges',
      'confirmed_edges',
      'open_edges',
      'separated_normative_questions',
      'rejected_false_premises',
    ] as const;
    for (const bucket of buckets) {
      const partial: Record<string, unknown> = { ...emptyState() };
      delete partial[bucket];
      expect(parseSessionMiniWorldModelV2(partial), bucket).toBeNull();
    }
    const noThesis: Record<string, unknown> = { ...emptyState() };
    delete noThesis.steelman_thesis;
    expect(parseSessionMiniWorldModelV2(noThesis)).toBeNull();
  });

  it('rejects a bucket that mixes non-string items and an optional id field that is not a string array', () => {
    expect(parseSessionMiniWorldModelV2({ ...emptyState(), open_edges: ['ok', 1] })).toBeNull();
    expect(parseSessionMiniWorldModelV2({ ...emptyState(), referenced_eval_ids: 'eval-1' })).toBeNull();
    expect(parseSessionMiniWorldModelV2({ ...emptyState(), referenced_refutation_ids: null })).toBeNull();
  });
});

describe('toLearningCandidateEvidenceDraftFromSessionWMV2 with partial session information', () => {
  it('builds a minimal draft from one ground and one open edge, omitting every optional field', () => {
    const result = toLearningCandidateEvidenceDraftFromSessionWMV2(
      emptyState({ superseded_edges: ['旧→新(eval-2)'], open_edges: ['未計測'] }),
      { proposedChangeNote: '  方針を更新  ', containsCredential: noCredential },
    );
    expect(result).toEqual({
      ok: true,
      draft: {
        proposedChangeNote: '方針を更新',
        grounds: ['旧→新(eval-2)'],
        counterexamples: [],
        uncertainty: ['未計測'],
      },
    });
  });

  it('omits id and competing model fields when every given value is filtered out', () => {
    const result = toLearningCandidateEvidenceDraftFromSessionWMV2(
      emptyState({
        confirmed_edges: ['確認済み'],
        open_edges: ['未確認'],
        referenced_refutation_ids: ['', '   '],
        referenced_eval_ids: ['SECRET-eval'],
      }),
      {
        proposedChangeNote: 'note',
        competingModels: [{ hypothesis: 'SECRET', comparison: 'c' }],
        containsCredential: (text) => text.includes('SECRET'),
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft).not.toHaveProperty('addressedRefutationIds');
    expect(result.draft).not.toHaveProperty('addressedEvalIds');
    expect(result.draft).not.toHaveProperty('competingModels');
  });

  it('keeps a competing model without ref and puts observed counterexamples before rejected premises', () => {
    const result = toLearningCandidateEvidenceDraftFromSessionWMV2(
      emptyState({
        invariant_constraints: ['必須制約'],
        open_edges: ['未確認'],
        rejected_false_premises: ['棄却済み前提', '観測A'],
      }),
      {
        proposedChangeNote: 'note',
        observedCounterexamples: ['観測A'],
        competingModels: [{ hypothesis: '別仮説', comparison: '比較' }],
        containsCredential: noCredential,
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.counterexamples).toEqual(['観測A', '棄却済み前提']);
    expect(result.draft.competingModels).toEqual([{ hypothesis: '別仮説', comparison: '比較' }]);
  });

  it('treats whitespace-only grounds and open edges as missing', () => {
    expect(
      toLearningCandidateEvidenceDraftFromSessionWMV2(
        emptyState({ invariant_constraints: ['   '], open_edges: ['\n'] }),
        { proposedChangeNote: 'note', containsCredential: noCredential },
      ),
    ).toEqual({ ok: false, missing_required_fields: ['grounds', 'uncertainty'] });
  });

  it('does not clip long grounds to the pin limit and does not mutate the input state', () => {
    const longGround = 'g'.repeat(WM_V2_LIMITS.MAX_ITEM_CHARS + 40);
    const state = emptyState({ confirmed_edges: [longGround], open_edges: ['未確認'] });
    const snapshot = JSON.parse(JSON.stringify(state)) as unknown;
    const result = toLearningCandidateEvidenceDraftFromSessionWMV2(state, {
      proposedChangeNote: 'note',
      containsCredential: noCredential,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.grounds).toEqual([longGround]);
    expect(state).toEqual(snapshot);
  });
});
