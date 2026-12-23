import { describe, expect, it } from 'vitest';
import {
  AUDIT_LINE_STRIP_PREFIX,
  COMPACT_FOUR_BLOCK_GATE_PROMPT_V2,
  COMPACT_FOUR_BLOCK_GATE_PROMPT_V3,
  COMPACT_NON_EXPOSED_GATE_PROMPT_V32,
  COMPACT_NON_EXPOSED_V32_MODE,
  REASONING_GATE_MODES,
  SUPPORTED_REASONING_GATE_MODES,
  isReasoningGateMode,
  reasoningGatePrompt,
  resolveReasoningGateMode,
  resolveSupportedReasoningGateMode,
  shouldApplyReasoningGate,
  type ReasoningGateHostConfig,
  type SupportedReasoningGateHostConfig,
} from '../src/judgment-reasoning-gate-prompt.js';

const INVALID = 'judgment_reasoning_gate_mode_invalid';
const MODE_ENV = 'BRAINBASE_JUDGMENT_REASONING_GATE_MODE';
const PROJECTS_ENV = 'BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS';

// Untyped escape hatch for probing values outside the published option unions.
const rawOptions = (mode: unknown): ReasoningGateHostConfig & SupportedReasoningGateHostConfig =>
  ({ reasoningGateMode: mode }) as ReasoningGateHostConfig & SupportedReasoningGateHostConfig;

const resolvers = [
  ['resolveReasoningGateMode', resolveReasoningGateMode],
  ['resolveSupportedReasoningGateMode', resolveSupportedReasoningGateMode],
] as const;

describe('reasoning gate mode constants', () => {
  it('pins the published v3.x mode list in order', () => {
    expect([...REASONING_GATE_MODES]).toEqual(['off', 'compact_4block_v3', 'compact_4block_with_wm']);
  });

  it('keeps the v3.2 mode out of the v3.x list and appends it to the supported list', () => {
    expect(COMPACT_NON_EXPOSED_V32_MODE).toBe('compact_non_exposed_v32');
    expect(REASONING_GATE_MODES as readonly string[]).not.toContain(COMPACT_NON_EXPOSED_V32_MODE);
    expect([...SUPPORTED_REASONING_GATE_MODES]).toEqual([...REASONING_GATE_MODES, COMPACT_NON_EXPOSED_V32_MODE]);
  });

  it('has no duplicate modes and never lists the legacy alias', () => {
    expect(new Set(SUPPORTED_REASONING_GATE_MODES).size).toBe(SUPPORTED_REASONING_GATE_MODES.length);
    expect(SUPPORTED_REASONING_GATE_MODES as readonly string[]).not.toContain('compact_4block_v2');
  });

  it('keeps the deprecated V2 prompt as an alias of V3', () => {
    expect(COMPACT_FOUR_BLOCK_GATE_PROMPT_V2).toBe(COMPACT_FOUR_BLOCK_GATE_PROMPT_V3);
  });

  it('maps every non-off supported mode to its prompt', () => {
    const nonOff = SUPPORTED_REASONING_GATE_MODES.filter(
      (m): m is Exclude<typeof m, 'off'> => m !== 'off',
    );
    expect(nonOff).toHaveLength(3);
    for (const mode of nonOff) {
      const expected = mode === COMPACT_NON_EXPOSED_V32_MODE
        ? COMPACT_NON_EXPOSED_GATE_PROMPT_V32
        : COMPACT_FOUR_BLOCK_GATE_PROMPT_V3;
      expect(reasoningGatePrompt(mode)).toBe(expected);
    }
    expect(COMPACT_NON_EXPOSED_GATE_PROMPT_V32).not.toBe(COMPACT_FOUR_BLOCK_GATE_PROMPT_V3);
  });

  it('never starts a prompt line with an audit strip prefix', () => {
    for (const prompt of [COMPACT_FOUR_BLOCK_GATE_PROMPT_V3, COMPACT_NON_EXPOSED_GATE_PROMPT_V32]) {
      expect(prompt.length).toBeGreaterThan(0);
      for (const line of prompt.split('\n')) {
        expect(AUDIT_LINE_STRIP_PREFIX.test(line)).toBe(false);
      }
    }
  });

  it('audit strip prefix matches only the documented prefixes', () => {
    expect(AUDIT_LINE_STRIP_PREFIX.test('🧠 x')).toBe(true);
    expect(AUDIT_LINE_STRIP_PREFIX.test('📚 Brainbase x')).toBe(true);
    expect(AUDIT_LINE_STRIP_PREFIX.test('⚠️ Brainbase x')).toBe(true);
    expect(AUDIT_LINE_STRIP_PREFIX.test('⚠️ 判断 x')).toBe(true);
    expect(AUDIT_LINE_STRIP_PREFIX.test('🧠x')).toBe(false);
    expect(AUDIT_LINE_STRIP_PREFIX.test(' 🧠 x')).toBe(false);
    expect(AUDIT_LINE_STRIP_PREFIX.test('⚠️ other')).toBe(false);
  });
});

describe('isReasoningGateMode', () => {
  it.each([...REASONING_GATE_MODES])('accepts v3.x mode %s', (mode) => {
    expect(isReasoningGateMode(mode)).toBe(true);
  });

  it.each([
    COMPACT_NON_EXPOSED_V32_MODE,
    'compact_4block_v2',
    '',
    ' ',
    'OFF',
    ' off',
    'off ',
    'compact_4block',
    'unknown_mode',
    'toString',
    '__proto__',
  ])('rejects %j', (mode) => {
    expect(isReasoningGateMode(mode)).toBe(false);
  });
});

describe.each(resolvers)('%s shared boundaries', (_name, resolve) => {
  it('defaults to off when neither option nor env is set', () => {
    expect(resolve({}, {})).toBe('off');
    expect(resolve({ reasoningGateMode: undefined }, { [MODE_ENV]: undefined })).toBe('off');
  });

  it.each([...REASONING_GATE_MODES])('accepts v3.x mode %s from options and env', (mode) => {
    expect(resolve({ reasoningGateMode: mode }, {})).toBe(mode);
    expect(resolve({}, { [MODE_ENV]: mode })).toBe(mode);
  });

  it('maps the legacy compact_4block_v2 alias to compact_4block_v3', () => {
    expect(resolve({ reasoningGateMode: 'compact_4block_v2' }, {})).toBe('compact_4block_v3');
    expect(resolve({}, { [MODE_ENV]: 'compact_4block_v2' })).toBe('compact_4block_v3');
    expect(resolve({}, { [MODE_ENV]: '  compact_4block_v2  ' })).toBe('compact_4block_v3');
  });

  it('prefers the option over the env value', () => {
    expect(resolve({ reasoningGateMode: 'off' }, { [MODE_ENV]: 'compact_4block_v3' })).toBe('off');
    expect(resolve({ reasoningGateMode: 'compact_4block_with_wm' }, { [MODE_ENV]: 'bogus' }))
      .toBe('compact_4block_with_wm');
  });

  it('trims the env value but not the option value', () => {
    expect(resolve({}, { [MODE_ENV]: '\t compact_4block_v3 \n' })).toBe('compact_4block_v3');
    expect(() => resolve(rawOptions(' compact_4block_v3 '), {})).toThrow(INVALID);
  });

  it('treats empty or whitespace-only env mode as invalid instead of falling back to off', () => {
    expect(() => resolve({}, { [MODE_ENV]: '' })).toThrow(INVALID);
    expect(() => resolve({}, { [MODE_ENV]: '   ' })).toThrow(INVALID);
  });

  it('treats an empty option mode as invalid (?? does not fall through on empty string)', () => {
    expect(() => resolve(rawOptions(''), { [MODE_ENV]: 'off' })).toThrow(INVALID);
  });

  it('falls through to env when the option is null', () => {
    expect(resolve(rawOptions(null), { [MODE_ENV]: 'compact_4block_v3' })).toBe('compact_4block_v3');
  });

  it.each(['OFF', 'Compact_4block_v3', 'unknown_mode', 'compact_4block', 'toString', '__proto__', 'constructor'])(
    'throws on unknown mode %j from options and env',
    (mode) => {
      expect(() => resolve(rawOptions(mode), {})).toThrow(INVALID);
      expect(() => resolve({}, { [MODE_ENV]: mode })).toThrow(INVALID);
    },
  );

  it('validates the mode before the canary fallback', () => {
    expect(() => resolve(rawOptions('bogus'), {}, 'outside')).toThrow(
      new Error(INVALID),
    );
    expect(() =>
      resolve({ ...rawOptions('bogus'), reasoningGateCanaryProjects: ['canary'] }, {}, 'outside'),
    ).toThrow(INVALID);
    expect(() => resolve({}, { [MODE_ENV]: 'bogus', [PROJECTS_ENV]: 'canary' }, 'outside')).toThrow(INVALID);
  });

  it('returns off for off regardless of canary configuration', () => {
    expect(resolve({ reasoningGateMode: 'off', reasoningGateCanaryProjects: ['a'] }, {}, 'a')).toBe('off');
    expect(resolve({}, { [MODE_ENV]: 'off', [PROJECTS_ENV]: 'a' }, 'b')).toBe('off');
  });

  describe('canary project fallback', () => {
    const on = 'compact_4block_v3' as const;

    it('applies the mode to every project when no canary list is configured', () => {
      expect(resolve({ reasoningGateMode: on }, {}, 'any')).toBe(on);
      expect(resolve({ reasoningGateMode: on }, {})).toBe(on);
    });

    it('treats empty / blank canary lists as unrestricted', () => {
      expect(resolve({ reasoningGateMode: on, reasoningGateCanaryProjects: [] }, {}, 'x')).toBe(on);
      expect(resolve({ reasoningGateMode: on, reasoningGateCanaryProjects: ['', '  '] }, {}, 'x')).toBe(on);
      expect(resolve({ reasoningGateMode: on }, { [PROJECTS_ENV]: '' }, 'x')).toBe(on);
      expect(resolve({ reasoningGateMode: on }, { [PROJECTS_ENV]: ' , ,, ' }, 'x')).toBe(on);
    });

    it('keeps the mode for trimmed project codes inside the canary list', () => {
      expect(resolve({ reasoningGateMode: on, reasoningGateCanaryProjects: [' alpha ', 'beta'] }, {}, ' alpha '))
        .toBe(on);
      expect(resolve({ reasoningGateMode: on }, { [PROJECTS_ENV]: ' alpha , beta ' }, 'beta')).toBe(on);
    });

    it('falls back to off outside the canary list or without a project code', () => {
      const options = { reasoningGateMode: on, reasoningGateCanaryProjects: ['alpha'] } as const;
      expect(resolve(options, {}, 'gamma')).toBe('off');
      expect(resolve(options, {}, 'ALPHA')).toBe('off');
      expect(resolve(options, {}, undefined)).toBe('off');
      expect(resolve(options, {}, '')).toBe('off');
      expect(resolve(options, {}, '   ')).toBe('off');
      expect(resolve({ reasoningGateMode: on }, { [PROJECTS_ENV]: 'alpha' }, 'gamma')).toBe('off');
    });

    it('lets the option canary list override the env canary list', () => {
      const env = { [PROJECTS_ENV]: 'alpha' };
      expect(resolve({ reasoningGateMode: on, reasoningGateCanaryProjects: ['beta'] }, env, 'beta')).toBe(on);
      expect(resolve({ reasoningGateMode: on, reasoningGateCanaryProjects: ['beta'] }, env, 'alpha')).toBe('off');
      // An empty option list still overrides the env list and means "no restriction".
      expect(resolve({ reasoningGateMode: on, reasoningGateCanaryProjects: [] }, env, 'gamma')).toBe(on);
    });
  });

  it('does not mutate its inputs', () => {
    const canary = [' alpha '];
    const options = Object.freeze({ reasoningGateMode: 'compact_4block_v3' as const, reasoningGateCanaryProjects: Object.freeze(canary) });
    const env = Object.freeze({ [MODE_ENV]: ' off ', [PROJECTS_ENV]: 'alpha' });
    expect(resolve(options, env, 'alpha')).toBe('compact_4block_v3');
    expect(canary).toEqual([' alpha ']);
    expect(env).toEqual({ [MODE_ENV]: ' off ', [PROJECTS_ENV]: 'alpha' });
  });
});

describe('v3.2 non-exposed mode resolver split', () => {
  it('legacy resolver rejects compact_non_exposed_v32 from options and env', () => {
    expect(() => resolveReasoningGateMode(rawOptions(COMPACT_NON_EXPOSED_V32_MODE), {})).toThrow(INVALID);
    expect(() => resolveReasoningGateMode({}, { [MODE_ENV]: COMPACT_NON_EXPOSED_V32_MODE })).toThrow(INVALID);
    expect(() =>
      resolveReasoningGateMode({}, { [MODE_ENV]: COMPACT_NON_EXPOSED_V32_MODE, [PROJECTS_ENV]: 'a' }, 'b'),
    ).toThrow(INVALID);
  });

  it('supported resolver accepts compact_non_exposed_v32 from options and env', () => {
    expect(resolveSupportedReasoningGateMode({ reasoningGateMode: COMPACT_NON_EXPOSED_V32_MODE }, {}))
      .toBe(COMPACT_NON_EXPOSED_V32_MODE);
    expect(resolveSupportedReasoningGateMode({}, { [MODE_ENV]: ` ${COMPACT_NON_EXPOSED_V32_MODE} ` }))
      .toBe(COMPACT_NON_EXPOSED_V32_MODE);
  });

  it('supported resolver applies the canary fallback to compact_non_exposed_v32', () => {
    const options = { reasoningGateMode: COMPACT_NON_EXPOSED_V32_MODE, reasoningGateCanaryProjects: ['alpha'] };
    expect(resolveSupportedReasoningGateMode(options, {}, 'alpha')).toBe(COMPACT_NON_EXPOSED_V32_MODE);
    expect(resolveSupportedReasoningGateMode(options, {}, 'beta')).toBe('off');
  });

  it('every resolved legacy mode satisfies isReasoningGateMode', () => {
    for (const mode of [...REASONING_GATE_MODES, 'compact_4block_v2'] as const) {
      expect(isReasoningGateMode(resolveReasoningGateMode({ reasoningGateMode: mode }, {}))).toBe(true);
    }
  });
});

describe('shouldApplyReasoningGate', () => {
  it('applies for empty or ordinary receipts', () => {
    expect(shouldApplyReasoningGate({})).toBe(true);
    expect(shouldApplyReasoningGate({ status: 'ok' })).toBe(true);
    expect(shouldApplyReasoningGate({ status: '' })).toBe(true);
    expect(shouldApplyReasoningGate({ selected_dag_ids: [] })).toBe(true);
    expect(shouldApplyReasoningGate({ status: 'ok', selected_dag_ids: ['analysis.v1'] })).toBe(true);
  });

  it('skips when status is needs_clarification', () => {
    expect(shouldApplyReasoningGate({ status: 'needs_clarification' })).toBe(false);
    expect(shouldApplyReasoningGate({ status: 'needs_clarification', selected_dag_ids: ['analysis.v1'] })).toBe(false);
  });

  it('skips when clarification.v1 is among the selected DAGs', () => {
    expect(shouldApplyReasoningGate({ selected_dag_ids: ['clarification.v1'] })).toBe(false);
    expect(shouldApplyReasoningGate({ status: 'ok', selected_dag_ids: ['analysis.v1', 'clarification.v1'] })).toBe(false);
  });

  it('matches status and DAG id exactly (no case folding, trimming, or prefix matching)', () => {
    expect(shouldApplyReasoningGate({ status: 'NEEDS_CLARIFICATION' })).toBe(true);
    expect(shouldApplyReasoningGate({ status: ' needs_clarification ' })).toBe(true);
    expect(shouldApplyReasoningGate({ selected_dag_ids: ['Clarification.v1'] })).toBe(true);
    expect(shouldApplyReasoningGate({ selected_dag_ids: ['clarification.v2'] })).toBe(true);
    expect(shouldApplyReasoningGate({ selected_dag_ids: ['clarification'] })).toBe(true);
    expect(shouldApplyReasoningGate({ selected_dag_ids: [' clarification.v1'] })).toBe(true);
  });
});
