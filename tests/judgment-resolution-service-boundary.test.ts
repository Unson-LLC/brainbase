import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  JudgmentResolutionError as ContractJudgmentResolutionError,
  canonicalJson as contractCanonicalJson,
  computeRequestDigest as contractComputeRequestDigest,
  sha256Hex as contractSha256Hex,
} from '../src/judgment-resolution-contract.js';
import {
  isJudgmentBearing as runtimeIsJudgmentBearing,
  validateManifestLock as runtimeValidateManifestLock,
  validateRuntimeInput,
} from '../src/judgment-runtime-resolution.js';
import {
  JudgmentResolutionError,
  JudgmentResolutionService,
  canonicalJson,
  computeRequestDigest,
  isJudgmentBearing,
  sha256Hex,
  validateManifestLock,
} from '../src/judgment-resolution-service.js';

// Boundary tests for the judgment resolution contract: canonical digests,
// judgment-bearing classification, manifest lock validation, and the
// JudgmentResolutionError raised when a digest does not match.
// Synthetic data only; no filesystem, network, database, or auth.

const LOCK_SCHEMA = 'brainbase-judgment-manifest-lock-v1' as const;
const digestA = 'a'.repeat(64);
const digestB = 'b'.repeat(64);
const digestC = 'c'.repeat(64);

const lockOf = (...entries: Array<[string, string]>) => ({
  schema_version: LOCK_SCHEMA,
  entries: entries.map(([runtime_version, manifest_digest]) => ({ runtime_version, manifest_digest })),
});

const classification = (overrides: Record<string, unknown> = {}) => ({
  intent: 'answer',
  domains: ['general'],
  signals: [],
  action_kind: 'none',
  risk: 'low',
  confidence: 'confirmed',
  ...overrides,
}) as never;

describe('canonicalJson', () => {
  it('is re-exported by the service module as the same shared contract functions', () => {
    expect(canonicalJson).toBe(contractCanonicalJson);
    expect(computeRequestDigest).toBe(contractComputeRequestDigest);
    expect(sha256Hex).toBe(contractSha256Hex);
    expect(JudgmentResolutionError).toBe(ContractJudgmentResolutionError);
    expect(isJudgmentBearing).toBe(runtimeIsJudgmentBearing);
    expect(validateManifestLock).toBe(runtimeValidateManifestLock);
  });

  it('produces identical bytes regardless of key insertion order, at every depth', () => {
    const left = { b: 1, a: { d: [{ y: 2, x: 1 }], c: null } };
    const right = { a: { c: null, d: [{ x: 1, y: 2 }] }, b: 1 };
    expect(canonicalJson(left)).toBe(canonicalJson(right));
    expect(canonicalJson(left)).toBe('{"a":{"c":null,"d":[{"x":1,"y":2}]},"b":1}');
  });

  it('preserves array order', () => {
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]));
    expect(canonicalJson([2, 1])).toBe('[2,1]');
  });

  it('sorts keys by Unicode code point, not UTF-16 code unit', () => {
    // U+FF61 sorts before U+1F600 by code point, but after it by UTF-16 unit (0xD83D).
    const astral = '\u{1F600}';
    const bmpHigh = '｡';
    const value = { [astral]: 1, [bmpHigh]: 2, B: 3, a: 4 };
    expect(canonicalJson(value)).toBe(`{"B":3,"a":4,"${bmpHigh}":2,"${astral}":1}`);
  });

  it('serializes primitives like JSON.stringify', () => {
    expect(canonicalJson(null)).toBe('null');
    expect(canonicalJson(true)).toBe('true');
    expect(canonicalJson('日本語"')).toBe(JSON.stringify('日本語"'));
    expect(canonicalJson(-0.5)).toBe('-0.5');
    expect(canonicalJson({})).toBe('{}');
    expect(canonicalJson([])).toBe('[]');
  });

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
  ])('rejects non-finite number %s', (_label, value) => {
    expect(() => canonicalJson(value)).toThrow(TypeError);
    expect(() => canonicalJson({ nested: [value] })).toThrow('canonical JSON only supports finite numbers');
  });

  it('rejects undefined object values instead of silently dropping them', () => {
    expect(() => canonicalJson({ a: undefined })).toThrow('canonical JSON does not support undefined');
  });

  it.each([
    ['undefined', undefined],
    ['bigint', 1n],
    ['function', () => 1],
    ['symbol', Symbol('x')],
  ])('rejects unsupported top-level type %s', (label, value) => {
    expect(() => canonicalJson(value)).toThrow(`canonical JSON does not support ${label}`);
  });

  it('rejects unsupported values nested inside arrays', () => {
    expect(() => canonicalJson([1, undefined])).toThrow(TypeError);
  });
});

describe('sha256Hex and computeRequestDigest', () => {
  it('sha256Hex returns the lowercase 64-hex SHA-256 of a UTF-8 string', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('判断')).toBe(createHash('sha256').update('判断', 'utf8').digest('hex'));
    expect(sha256Hex('x')).toMatch(/^[a-f0-9]{64}$/);
  });

  it('computeRequestDigest is sha256 of the canonical JSON', () => {
    const input = { turn_id: 't-1', request: 'hello', nested: { z: 1, a: [true, null] } };
    expect(computeRequestDigest(input)).toBe(sha256Hex(canonicalJson(input)));
  });

  it('is deterministic under key reordering and sensitive to any value change', () => {
    const a = computeRequestDigest({ request: 'r', turn_id: 't', project_code: null });
    const b = computeRequestDigest({ project_code: null, turn_id: 't', request: 'r' });
    expect(a).toBe(b);
    expect(computeRequestDigest({ request: 'r', turn_id: 't', project_code: 'p' })).not.toBe(a);
    expect(computeRequestDigest({ request: 'r ', turn_id: 't', project_code: null })).not.toBe(a);
  });

  it('propagates canonicalization errors instead of hashing a lossy form', () => {
    expect(() => computeRequestDigest({ request: undefined })).toThrow(TypeError);
    expect(() => computeRequestDigest({ score: Number.NaN })).toThrow(TypeError);
  });
});

describe('isJudgmentBearing', () => {
  it('returns false for a null classification', () => {
    expect(isJudgmentBearing(null)).toBe(false);
  });

  it.each(['design', 'review', 'operate'])('is true for judgment intent %s', (intent) => {
    expect(isJudgmentBearing(classification({ intent }))).toBe(true);
  });

  it.each(['implement', 'diagnose', 'investigate', 'answer'])(
    'is false for non-judgment intent %s with non-judgment domains',
    (intent) => {
      expect(isJudgmentBearing(classification({ intent, domains: ['general', 'engineering'] }))).toBe(false);
    },
  );

  it.each(['personal_judgment', 'organization'])('is true when any domain is %s', (domain) => {
    expect(isJudgmentBearing(classification({ intent: 'answer', domains: ['general', domain] }))).toBe(true);
  });

  it('is false for an empty domain list with a non-judgment intent', () => {
    expect(isJudgmentBearing(classification({ intent: 'implement', domains: [] }))).toBe(false);
  });
});

describe('validateManifestLock', () => {
  it('accepts a well-formed lock', () => {
    expect(validateManifestLock(lockOf(['v1', digestA]))).toBe(true);
    expect(validateManifestLock(lockOf(['v1', digestA], ['v2', digestB]))).toBe(true);
  });

  it.each([
    ['null lock', null],
    ['wrong schema version', { schema_version: 'brainbase-judgment-manifest-lock-v2', entries: [{ runtime_version: 'v1', manifest_digest: digestA }] }],
    ['entries not an array', { schema_version: LOCK_SCHEMA, entries: {} }],
    ['empty entries', { schema_version: LOCK_SCHEMA, entries: [] }],
  ])('rejects invalid schema: %s', (_label, lock) => {
    expect(() => validateManifestLock(lock as never)).toThrow('judgment manifest lock schema is invalid');
  });

  it.each([
    ['null entry', null],
    ['missing runtime_version', { manifest_digest: digestA }],
    ['empty runtime_version', { runtime_version: '', manifest_digest: digestA }],
    ['non-string runtime_version', { runtime_version: 1, manifest_digest: digestA }],
  ])('rejects invalid runtime version: %s', (_label, entry) => {
    expect(() => validateManifestLock({ schema_version: LOCK_SCHEMA, entries: [entry] } as never))
      .toThrow('judgment manifest lock runtime version is invalid');
  });

  it('rejects duplicate runtime versions', () => {
    expect(() => validateManifestLock(lockOf(['v1', digestA], ['v1', digestB])))
      .toThrow("judgment manifest lock duplicate runtime version 'v1'");
  });

  it.each([
    ['uppercase hex', 'A'.repeat(64)],
    ['63 chars', 'a'.repeat(63)],
    ['65 chars', 'a'.repeat(65)],
    ['non-hex', 'g'.repeat(64)],
    ['non-string', 42],
  ])('rejects invalid manifest digest: %s', (_label, digest) => {
    expect(() => validateManifestLock({
      schema_version: LOCK_SCHEMA,
      entries: [{ runtime_version: 'v1', manifest_digest: digest }],
    } as never)).toThrow('judgment manifest lock digest is invalid');
  });

  it('throws TypeError, not JudgmentResolutionError, for lock defects', () => {
    let caught: unknown;
    try {
      validateManifestLock(lockOf(['v1', 'bad']));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(TypeError);
    expect(caught).not.toBeInstanceOf(JudgmentResolutionError);
  });

  describe('append-only against previous lock', () => {
    const previous = lockOf(['v1', digestA], ['v2', digestB]);

    it('accepts an identical lock and an appended entry', () => {
      expect(validateManifestLock(lockOf(['v1', digestA], ['v2', digestB]), previous)).toBe(true);
      expect(validateManifestLock(lockOf(['v1', digestA], ['v2', digestB], ['v3', digestC]), previous)).toBe(true);
    });

    it('compares entries canonically, so key order inside an entry does not matter', () => {
      const reordered = {
        schema_version: LOCK_SCHEMA,
        entries: [
          { manifest_digest: digestA, runtime_version: 'v1' },
          { manifest_digest: digestB, runtime_version: 'v2' },
        ],
      };
      expect(validateManifestLock(reordered, previous)).toBe(true);
    });

    it.each([
      ['removed entry', lockOf(['v1', digestA])],
      ['rewritten digest', lockOf(['v1', digestA], ['v2', digestC])],
      ['reordered entries', lockOf(['v2', digestB], ['v1', digestA])],
      ['inserted entry before existing', lockOf(['v0', digestC], ['v1', digestA], ['v2', digestB])],
    ])('rejects %s', (_label, lock) => {
      expect(() => validateManifestLock(lock, previous)).toThrow('judgment manifest lock is append-only');
    });

    it('rejects a previous lock with a different schema version or malformed entries', () => {
      expect(() => validateManifestLock(lockOf(['v1', digestA]), { schema_version: 'other', entries: [] } as never))
        .toThrow('judgment manifest lock is append-only');
      expect(() => validateManifestLock(lockOf(['v1', digestA]), { schema_version: LOCK_SCHEMA, entries: null } as never))
        .toThrow('judgment manifest lock is append-only');
    });
  });

  describe('current runtime pair', () => {
    const lock = lockOf(['v1', digestA], ['v2', digestB]);

    it('accepts when the last entry matches the current pair', () => {
      expect(validateManifestLock(lock, null, { runtimeVersion: 'v2', manifestDigest: digestB })).toBe(true);
    });

    it.each([
      ['older entry instead of last', { runtimeVersion: 'v1', manifestDigest: digestA }],
      ['version mismatch', { runtimeVersion: 'v3', manifestDigest: digestB }],
      ['digest mismatch', { runtimeVersion: 'v2', manifestDigest: digestC }],
    ])('rejects %s', (_label, current) => {
      expect(() => validateManifestLock(lock, null, current))
        .toThrow('judgment manifest lock current pair does not match');
    });

    it('checks append-only before the current pair', () => {
      expect(() => validateManifestLock(lockOf(['v1', digestC]), lockOf(['v1', digestA]), {
        runtimeVersion: 'v1',
        manifestDigest: digestC,
      })).toThrow('judgment manifest lock is append-only');
    });
  });
});

describe('JudgmentResolutionError', () => {
  it('carries code and status with a default status of 400', () => {
    const error = new JudgmentResolutionError('judgment_resolution_input_invalid', 'bad input');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('JudgmentResolutionError');
    expect(error.code).toBe('judgment_resolution_input_invalid');
    expect(error.status).toBe(400);
    expect(error.message).toBe('bad input');
  });

  it('serializes to a stable JSON shape without a stack', () => {
    const error = new JudgmentResolutionError('conflict', 'digest mismatch', 409);
    expect(error.toJSON()).toEqual({ name: 'JudgmentResolutionError', code: 'conflict', status: 409, message: 'digest mismatch' });
    expect(JSON.parse(JSON.stringify(error))).toEqual(error.toJSON());
  });
});

describe('validateRuntimeInput source_digest boundary', () => {
  // The manifest is only consulted for prior receipts / model_interpretation,
  // both of which are empty here, so a minimal synthetic manifest suffices.
  const manifest = {} as never;

  const buildInput = (request = 'synthetic request') => {
    const context = {
      schema_version: 'brainbase-conversation-context-v1',
      session_ref: digestA,
      messages: [{ sequence: 0, turn_id: 'turn-1', role: 'user', phase: null, text: request }],
      prior_receipts: [],
      runtime: { host: 'codex', model: null, permission_mode: null, project_binding: null },
      instruction_bindings: [],
      completeness: 'complete',
    };
    return {
      request,
      turn_id: 'turn-1',
      conversation_context: { ...context, source_digest: computeRequestDigest(context) },
    };
  };

  const captureError = (fn: () => unknown): JudgmentResolutionError => {
    try {
      fn();
    } catch (error) {
      return error as JudgmentResolutionError;
    }
    throw new Error('expected a JudgmentResolutionError');
  };

  it('accepts a context whose source_digest is the canonical digest of the rest of the context', () => {
    const result = validateRuntimeInput(buildInput(), manifest);
    expect(result.request).toBe('synthetic request');
    expect(result.project_code).toBeNull();
    expect(result.model_interpretation).toBeNull();
    expect(result.conversation_context?.source_digest).toBe(buildInput().conversation_context.source_digest);
  });

  it('is insensitive to key order in the submitted context', () => {
    const input = buildInput();
    const { conversation_context: ctx } = input;
    const reordered = {
      ...input,
      conversation_context: {
        source_digest: ctx.source_digest,
        completeness: ctx.completeness,
        instruction_bindings: ctx.instruction_bindings,
        runtime: { project_binding: null, permission_mode: null, model: null, host: 'codex' },
        prior_receipts: ctx.prior_receipts,
        messages: ctx.messages,
        session_ref: ctx.session_ref,
        schema_version: ctx.schema_version,
      },
    };
    expect(() => validateRuntimeInput(reordered, manifest)).not.toThrow();
  });

  it('raises JudgmentResolutionError when source_digest does not match the canonical context', () => {
    const input = buildInput();
    input.conversation_context.source_digest = digestB;
    const error = captureError(() => validateRuntimeInput(input, manifest));
    expect(error).toBeInstanceOf(JudgmentResolutionError);
    expect(error.code).toBe('judgment_resolution_input_invalid');
    expect(error.status).toBe(400);
    expect(error.message).toBe('conversation_context.source_digest does not match canonical context');
  });

  it('detects tampering with the context after the digest was computed', () => {
    const input = buildInput();
    input.conversation_context.session_ref = digestC;
    const error = captureError(() => validateRuntimeInput(input, manifest));
    expect(error).toBeInstanceOf(JudgmentResolutionError);
    expect(error.message).toBe('conversation_context.source_digest does not match canonical context');
  });

  it('rejects a malformed source_digest before comparing digests', () => {
    const input = buildInput();
    input.conversation_context.source_digest = 'A'.repeat(64);
    const error = captureError(() => validateRuntimeInput(input, manifest));
    expect(error).toBeInstanceOf(JudgmentResolutionError);
    expect(error.message).toBe('conversation_context.source_digest is invalid');
  });
});

// ---- JudgmentResolutionService ------------------------------------------
// Synthetic manifest, aligned with tests/judgment-runtime-resolution.test.ts.
const autonomy = {
  schema_version: 'brainbase-autonomy-policy-v1',
  continue_risks: ['low', 'medium'],
  escalate_risks: [],
  escalate_action_kinds: [],
  runtime_escalation_reasons: [
    'irreversible_action',
    'missing_authority',
    'owner_value_choice',
    'required_input_unavailable',
    'evidenced_terminal_blocker',
  ],
};

const node = (id: string) => ({
  id,
  kind: 'common',
  instruction: `instruction:${id}`,
  required_capability_template: null,
});

const fixtureManifest: any = {
  schema_version: 'brainbase-judgment-runtime-v1',
  runtime_version: 'judgment-runtime-test-1',
  autonomy,
  selectors: {
    domain_order: ['general', 'knowledge', 'personal_judgment', 'engineering', 'organization', 'operations'],
    signal_order: [
      'cumulative_effect',
      'complexity_growth',
      'threshold_proposal',
      'parallel_exploration',
      'authority_boundary',
      'problem_frame_uncertain',
      'external_outcome',
    ],
    domain_dags: {
      general: 'general.v1',
      knowledge: 'general.v1',
      personal_judgment: 'personal-judgment.v1',
      engineering: 'engineering.v1',
      organization: 'general.v1',
      operations: 'general.v1',
    },
    signal_dags: {
      cumulative_effect: 'general.v1',
      complexity_growth: 'general.v1',
      threshold_proposal: 'general.v1',
      parallel_exploration: 'general.v1',
      authority_boundary: 'authority.v1',
      problem_frame_uncertain: 'general.v1',
      external_outcome: 'authority.v1',
    },
    engineering_implementation_dag: 'engineering.v1',
    authority_dag: 'authority.v1',
    clarification_dag: 'clarification.v1',
  },
  semantic_matchers: {
    intents: {
      operate: ['operate'],
      implement: ['implement'],
      review: ['review'],
      diagnose: ['diagnose'],
      design: ['design'],
      investigate: ['investigate'],
      answer: ['answer'],
    },
    domains: {
      engineering: ['engineering'],
      knowledge: ['knowledge'],
      personal_judgment: ['personal_judgment'],
      organization: ['organization'],
      operations: ['operations'],
    },
    signals: {
      cumulative_effect: ['cumulative_effect'],
      complexity_growth: ['complexity_growth'],
      threshold_proposal: ['threshold_proposal'],
      parallel_exploration: ['parallel_exploration'],
      authority_boundary: ['authority_boundary'],
      problem_frame_uncertain: ['problem_frame_uncertain'],
      external_outcome: ['external_outcome'],
    },
    safety: {
      write: ['write'],
      external: ['external'],
      critical: ['critical'],
    },
    positive_commands: ['implement', 'operate'],
    follow_up: ['this'],
  },
  host_bindings: [{ adapter_id: 'test-host', adapter_version: '1', status: 'managed' }],
  policies: [],
  nodes: [
    node('entry'),
    node('reconcile'),
    node('goal'),
    node('engineering'),
    node('authority'),
    node('merge'),
    node('receipt'),
    node('clarification'),
  ],
  dags: [
    { id: 'general.v1', kind: 'domain', path: ['goal'], policy_ids: [] },
    { id: 'engineering.v1', kind: 'domain', path: ['engineering'], policy_ids: [] },
    { id: 'personal-judgment.v1', kind: 'domain', path: ['engineering'], policy_ids: [] },
    { id: 'authority.v1', kind: 'constraint', path: ['authority'], policy_ids: [] },
    { id: 'clarification.v1', kind: 'fail_closed', path: ['clarification'], policy_ids: [] },
  ],
  composition_edges: [],
};

const managedHost = { adapter_id: 'test-host', adapter_version: '1', status: 'managed' };
const manifestDigest = sha256Hex(canonicalJson(fixtureManifest));

function serviceFor(overrides: Record<string, unknown> = {}) {
  return new JudgmentResolutionService({
    manifest: fixtureManifest,
    manifestLock: lockOf([fixtureManifest.runtime_version, manifestDigest]),
    authorizePolicy: () => true,
    now: () => new Date('2026-12-18T00:00:00Z'),
    id: () => 'jr_fixed',
    ...overrides,
  } as never);
}

function serviceInput(request = 'implement engineering') {
  const context = {
    schema_version: 'brainbase-conversation-context-v1',
    session_ref: digestA,
    messages: [{ sequence: 0, turn_id: 'turn-1', role: 'user', phase: null, text: request }],
    prior_receipts: [],
    runtime: { host: 'codex', model: null, permission_mode: null, project_binding: null },
    instruction_bindings: [],
    completeness: 'complete',
  };
  return {
    request,
    turn_id: 'turn-1',
    model_interpretation: {
      intent: 'implement',
      domains: ['engineering'],
      action_kind: 'write',
      risk: 'medium',
      confidence: 'confirmed',
      signals: [],
    },
    conversation_context: { ...context, source_digest: sha256Hex(canonicalJson(context)) },
  };
}

function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).reverse().map((key) => [key, reverseKeys((value as Record<string, unknown>)[key])]));
  }
  return value;
}

function thrown(fn: () => unknown): JudgmentResolutionError {
  try {
    fn();
  } catch (error) {
    return error as JudgmentResolutionError;
  }
  throw new Error('expected an error');
}

describe('JudgmentResolutionService manifest lock boundary', () => {
  it('constructs when the lock ends with the manifest runtime version and canonical digest', () => {
    expect(() => serviceFor()).not.toThrow();
  });

  it('accepts a lock whose earlier entries are history, as long as the last pair is current', () => {
    expect(() => serviceFor({
      manifestLock: lockOf(['older', digestB], [fixtureManifest.runtime_version, manifestDigest]),
    })).not.toThrow();
  });

  it.each([
    ['digest of a different manifest', () => lockOf([fixtureManifest.runtime_version, digestB]), 'judgment manifest lock current pair does not match'],
    ['different runtime version', () => lockOf(['other-version', manifestDigest]), 'judgment manifest lock current pair does not match'],
    ['current pair not last', () => lockOf([fixtureManifest.runtime_version, manifestDigest], ['newer', digestB]), 'judgment manifest lock current pair does not match'],
    ['empty entries', () => ({ schema_version: LOCK_SCHEMA, entries: [] }), 'judgment manifest lock schema is invalid'],
    ['malformed digest', () => lockOf([fixtureManifest.runtime_version, manifestDigest.toUpperCase()]), 'judgment manifest lock digest is invalid'],
  ])('wraps a lock mismatch (%s) as judgment_manifest_invalid / 500', (_label, makeLock, message) => {
    const error = thrown(() => serviceFor({ manifestLock: makeLock() }));
    expect(error).toBeInstanceOf(JudgmentResolutionError);
    expect(error.code).toBe('judgment_manifest_invalid');
    expect(error.status).toBe(500);
    expect(error.message).toBe(message);
  });

  it('detects a manifest edited after locking, even when only one value changed', () => {
    const tampered = { ...fixtureManifest, nodes: fixtureManifest.nodes.map((entry: any) => (
      entry.id === 'goal' ? { ...entry, instruction: 'instruction:goal (edited)' } : entry
    )) };
    const error = thrown(() => serviceFor({ manifest: tampered }));
    expect(error.code).toBe('judgment_manifest_invalid');
    expect(error.message).toBe('judgment manifest lock current pair does not match');
  });

  it('locks to canonical bytes, so a key-reordered manifest still matches the lock', () => {
    expect(() => serviceFor({ manifest: reverseKeys(fixtureManifest) })).not.toThrow();
  });

  it('wraps a schema-invalid manifest as judgment_manifest_invalid / 500', () => {
    const error = thrown(() => serviceFor({ manifest: { ...fixtureManifest, schema_version: 'wrong' } }));
    expect(error.code).toBe('judgment_manifest_invalid');
    expect(error.status).toBe(500);
    expect(error.message).toBe('judgment manifest schema is invalid');
  });
});

describe('JudgmentResolutionService.resolve boundaries', () => {
  it('reports exact host binding registration', () => {
    const service = serviceFor();
    expect(service.hasHostBinding('test-host', '1')).toBe(true);
    expect(service.hasHostBinding('test-host', '2')).toBe(false);
    expect(service.hasHostBinding('other-host', '1')).toBe(false);
  });

  it.each([
    ['missing host binding', undefined],
    ['unmanaged status', { ...managedHost, status: 'observed' }],
    ['unregistered adapter id', { ...managedHost, adapter_id: 'other-host' }],
    ['unregistered adapter version', { ...managedHost, adapter_version: '2' }],
  ])('rejects %s with judgment_host_binding_untrusted / 403', (_label, hostBinding) => {
    const error = thrown(() => serviceFor().resolve(serviceInput(), { hostBinding: hostBinding as never }));
    expect(error).toBeInstanceOf(JudgmentResolutionError);
    expect(error.code).toBe('judgment_host_binding_untrusted');
    expect(error.status).toBe(403);
  });

  it('validates input before the host binding, so a digest mismatch is a 400 even without a host', () => {
    const input = serviceInput();
    input.conversation_context.source_digest = digestB;
    const error = thrown(() => serviceFor().resolve(input));
    expect(error).toBeInstanceOf(JudgmentResolutionError);
    expect(error.code).toBe('judgment_resolution_input_invalid');
    expect(error.status).toBe(400);
    expect(error.message).toBe('conversation_context.source_digest does not match canonical context');
  });

  it('rejects a context edited after its source_digest was computed', () => {
    const input = serviceInput();
    input.conversation_context.messages[0].phase = 'final' as never;
    const error = thrown(() => serviceFor().resolve(input, { hostBinding: managedHost }));
    expect(error.code).toBe('judgment_resolution_input_invalid');
    expect(error.message).toBe('conversation_context.source_digest does not match canonical context');
  });

  it('binds the receipt to the locked manifest and to canonical request / plan digests', () => {
    const input = serviceInput();
    const receipt = serviceFor().resolve(input, { hostBinding: managedHost });
    expect(receipt).toMatchObject({
      resolution_id: 'jr_fixed',
      resolved_at: '2026-12-18T00:00:00.000Z',
      runtime_version: fixtureManifest.runtime_version,
      manifest_digest: manifestDigest,
      request_digest: computeRequestDigest(input),
      context_digest: sha256Hex(canonicalJson(input.conversation_context)),
      host_binding: { adapter_id: 'test-host', adapter_version: '1', status: 'managed', enforcement_level: 'host_contract' },
    });
    const { resolution_id: _id, resolved_at: _at, request_digest: _rd, plan_digest, ...plan } = receipt;
    expect(plan_digest).toBe(sha256Hex(canonicalJson(plan)));
    expect(plan_digest).toMatch(/^[a-f0-9]{64}$/);
  });

  it('produces identical digests when the same request arrives with different key order', () => {
    const service = serviceFor();
    const input = serviceInput();
    const reordered = reverseKeys(input) as Record<string, unknown>;
    expect(Object.keys(reordered)).not.toEqual(Object.keys(input));
    const a = service.resolve(input, { hostBinding: managedHost });
    const b = service.resolve(reordered, { hostBinding: managedHost });
    expect(b.request_digest).toBe(a.request_digest);
    expect(b.context_digest).toBe(a.context_digest);
    expect(b.plan_digest).toBe(a.plan_digest);
    expect(canonicalJson(b)).toBe(canonicalJson(a));
  });

  it('changes request and context digests when the request text changes', () => {
    const service = serviceFor();
    const a = service.resolve(serviceInput('implement engineering'), { hostBinding: managedHost });
    const b = service.resolve(serviceInput('implement engineering now'), { hostBinding: managedHost });
    expect(b.request_digest).not.toBe(a.request_digest);
    expect(b.context_digest).not.toBe(a.context_digest);
  });

  it('keeps plan_digest independent of resolution id and clock', () => {
    const input = serviceInput();
    const a = serviceFor().resolve(input, { hostBinding: managedHost });
    const b = serviceFor({ id: () => 'jr_other', now: () => new Date('2027-01-01T00:00:00Z') })
      .resolve(input, { hostBinding: managedHost });
    expect(b.resolution_id).not.toBe(a.resolution_id);
    expect(b.resolved_at).not.toBe(a.resolved_at);
    expect(b.plan_digest).toBe(a.plan_digest);
  });
});
