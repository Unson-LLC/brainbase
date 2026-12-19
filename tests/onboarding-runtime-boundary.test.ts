import { describe, expect, it } from 'vitest';
import {
  FIRST_VALUE_PRESENTATION_CONTRACT,
  ONBOARDING_OBSERVATION_CLASSES,
  ONBOARDING_RUNTIME_CONTRACT_VERSION,
  ONBOARDING_SOURCE_MODES,
  ONBOARDING_SOURCE_STATUSES,
  ONBOARDING_WORKFLOW_STATES,
  matchesFirstValuePresentation,
  type SourceMode,
  type SourceStatus,
  type WorkflowState
} from '../src/onboarding-runtime.js';
import { ONBOARDING_WORKFLOW_STATES as CORE_WORKFLOW_STATES } from '../src/connected-onboarding.js';

const VERSION = FIRST_VALUE_PRESENTATION_CONTRACT.version;
const SECTIONS = [...FIRST_VALUE_PRESENTATION_CONTRACT.sections];

describe('onboarding-runtime state constants', () => {
  it('pins the runtime contract version', () => {
    expect(ONBOARDING_RUNTIME_CONTRACT_VERSION).toBe('connected_onboarding.v1');
  });

  it('re-exports the same frozen workflow state array as the core module', () => {
    expect(ONBOARDING_WORKFLOW_STATES).toBe(CORE_WORKFLOW_STATES);
    expect(Object.isFrozen(ONBOARDING_WORKFLOW_STATES)).toBe(true);
    expect([...ONBOARDING_WORKFLOW_STATES]).toEqual([
      'initialized',
      'source_ready',
      'candidates_ready',
      'promotion_reviewed',
      'first_value_ready',
      'first_value_answer_reviewed'
    ]);
  });

  it('keeps source modes, source statuses and observation classes frozen, unique and exact', () => {
    const cases: Array<[readonly string[], string[]]> = [
      [ONBOARDING_SOURCE_MODES, ['mcp', 'drive', 'gmail', 'local_folder', 'single_document']],
      [ONBOARDING_SOURCE_STATUSES, ['ready', 'waiting_for_authorization', 'unavailable', 'error', 'unconfirmed']],
      [ONBOARDING_OBSERVATION_CLASSES, ['observed', 'inferred']],
      [ONBOARDING_WORKFLOW_STATES, [...CORE_WORKFLOW_STATES]]
    ];
    for (const [values, expected] of cases) {
      expect(Object.isFrozen(values)).toBe(true);
      expect([...values]).toEqual(expected);
      expect(new Set(values).size).toBe(values.length);
    }
  });

  it('rejects mutation of the frozen constant arrays', () => {
    expect(() => (ONBOARDING_SOURCE_MODES as unknown as string[]).push('web')).toThrow(TypeError);
    expect(() => (ONBOARDING_SOURCE_STATUSES as unknown as string[]).pop()).toThrow(TypeError);
    expect(() => { (ONBOARDING_OBSERVATION_CLASSES as unknown as string[])[0] = 'guessed'; }).toThrow(TypeError);
    expect(() => (ONBOARDING_WORKFLOW_STATES as unknown as string[]).reverse()).toThrow(TypeError);
    expect([...ONBOARDING_OBSERVATION_CLASSES]).toEqual(['observed', 'inferred']);
  });

  it('keeps the runtime arrays assignable to the exported union types', () => {
    const modes: readonly SourceMode[] = ONBOARDING_SOURCE_MODES;
    const statuses: readonly SourceStatus[] = ONBOARDING_SOURCE_STATUSES;
    const states: readonly WorkflowState[] = ONBOARDING_WORKFLOW_STATES;
    expect(modes.length + statuses.length + states.length).toBe(16);
  });
});

describe('FIRST_VALUE_PRESENTATION_CONTRACT', () => {
  it('pins version, section order and the human review requirement', () => {
    expect(FIRST_VALUE_PRESENTATION_CONTRACT).toEqual({
      version: 'first_value_clarity.v1',
      sections: ['覚えていたこと', 'つながったこと', '次にできること'],
      humanReviewRequired: true
    });
  });

  it('is deeply frozen', () => {
    expect(Object.isFrozen(FIRST_VALUE_PRESENTATION_CONTRACT)).toBe(true);
    expect(Object.isFrozen(FIRST_VALUE_PRESENTATION_CONTRACT.sections)).toBe(true);
    expect(() => {
      (FIRST_VALUE_PRESENTATION_CONTRACT as { humanReviewRequired: boolean }).humanReviewRequired = false;
    }).toThrow(TypeError);
    expect(() => (FIRST_VALUE_PRESENTATION_CONTRACT.sections as unknown as string[]).push('extra')).toThrow(TypeError);
    expect(FIRST_VALUE_PRESENTATION_CONTRACT.humanReviewRequired).toBe(true);
    expect(FIRST_VALUE_PRESENTATION_CONTRACT.sections).toHaveLength(3);
  });

  it('uses a version distinct from the runtime contract version', () => {
    expect(FIRST_VALUE_PRESENTATION_CONTRACT.version).not.toBe(ONBOARDING_RUNTIME_CONTRACT_VERSION);
  });
});

describe('matchesFirstValuePresentation', () => {
  it('accepts the exact version with the exact sections', () => {
    expect(matchesFirstValuePresentation(VERSION, SECTIONS)).toBe(true);
    expect(matchesFirstValuePresentation(VERSION, FIRST_VALUE_PRESENTATION_CONTRACT.sections)).toBe(true);
  });

  it('does not mutate the sections it is given', () => {
    const sections = [...SECTIONS];
    matchesFirstValuePresentation(VERSION, sections);
    expect(sections).toEqual(SECTIONS);
  });

  it.each([
    ['other version', 'first_value_clarity.v2'],
    ['runtime contract version', ONBOARDING_RUNTIME_CONTRACT_VERSION],
    ['trailing space', `${VERSION} `],
    ['upper case', VERSION.toUpperCase()],
    ['empty string', ''],
    ['undefined', undefined],
    ['null', null],
    ['number', 1],
    ['boxed string', new String(VERSION)],
    ['array of version', [VERSION]]
  ])('rejects a version that is not the exact string (%s)', (_label, version) => {
    expect(matchesFirstValuePresentation(version, SECTIONS)).toBe(false);
  });

  it.each([
    ['reordered', [SECTIONS[1], SECTIONS[0], SECTIONS[2]]],
    ['reversed', [...SECTIONS].reverse()],
    ['missing last', SECTIONS.slice(0, 2)],
    ['missing first', SECTIONS.slice(1)],
    ['extra trailing', [...SECTIONS, '補足']],
    ['duplicated section', [SECTIONS[0], SECTIONS[0], SECTIONS[2]]],
    ['whitespace padded', SECTIONS.map((section) => ` ${section}`)],
    ['empty array', []],
    ['nested array', [SECTIONS]],
    ['undefined entry', [SECTIONS[0], undefined, SECTIONS[2]]]
  ])('rejects sections that differ from the contract (%s)', (_label, sections) => {
    expect(matchesFirstValuePresentation(VERSION, sections)).toBe(false);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['joined string', SECTIONS.join(',')],
    ['array-like object', { 0: SECTIONS[0], 1: SECTIONS[1], 2: SECTIONS[2], length: 3 }],
    ['Set', new Set(SECTIONS)]
  ])('rejects sections that are not an array (%s)', (_label, sections) => {
    expect(matchesFirstValuePresentation(VERSION, sections)).toBe(false);
  });

  it('rejects a sparse array of the right length', () => {
    const sparse = new Array<string>(SECTIONS.length);
    sparse[0] = SECTIONS[0];
    sparse[2] = SECTIONS[2];
    expect(matchesFirstValuePresentation(VERSION, sparse)).toBe(false);
  });

  it('requires both version and sections to match', () => {
    expect(matchesFirstValuePresentation('first_value_clarity.v0', SECTIONS.slice(0, 2))).toBe(false);
    expect(matchesFirstValuePresentation(undefined, undefined)).toBe(false);
  });
});
