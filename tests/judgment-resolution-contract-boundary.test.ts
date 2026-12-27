import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  JudgmentResolutionError,
  canonicalJson,
  computeRequestDigest,
  sha256Hex
} from '../src/judgment-resolution-contract.js';

// Boundary cases for empty optional fields in a judgment request.
// The existing contract test pins golden vectors, code-point key order and the
// rejection of NaN / Infinity / undefined-valued keys / functions / bigint.
// This file pins how *empty* values are canonicalized: they are kept as-is
// (never dropped or merged with an absent key), while undefined is refused
// wherever it appears, so Host and resolver cannot silently disagree.

const digestOf = (bytes: string): string => createHash('sha256').update(bytes).digest('hex');

describe('judgment resolution contract: empty optional fields', () => {
  it('keeps empty string, empty array, empty object and null as distinct canonical values', () => {
    expect(canonicalJson({ note: '', tags: [], meta: {}, reason: null }))
      .toBe('{"meta":{},"note":"","reason":null,"tags":[]}');
  });

  it('canonicalizes empty top-level values without adding or removing anything', () => {
    expect(canonicalJson({})).toBe('{}');
    expect(canonicalJson([])).toBe('[]');
    expect(canonicalJson('')).toBe('""');
    expect(canonicalJson(null)).toBe('null');
  });

  it('keeps nested empty containers in place and still sorts their parent keys', () => {
    expect(canonicalJson({ z: { inner: [] }, a: [{}, [], ''] }))
      .toBe('{"a":[{},[],""],"z":{"inner":[]}}');
  });

  it('sorts an empty-string key before every other key', () => {
    expect(canonicalJson({ b: 1, '': 0, a: 2 })).toBe('{"":0,"a":2,"b":1}');
  });

  it('gives an omitted optional field and each empty form a different request digest', () => {
    const base = { request: 'q', turn_id: 't' };
    const variants = {
      omitted: base,
      nullValue: { ...base, project_code: null },
      emptyString: { ...base, project_code: '' },
      emptyArray: { ...base, project_code: [] },
      emptyObject: { ...base, project_code: {} }
    };
    const digests = Object.values(variants).map((input) => computeRequestDigest(input));
    expect(new Set(digests).size).toBe(digests.length);
    expect(computeRequestDigest(variants.omitted))
      .toBe(digestOf('{"request":"q","turn_id":"t"}'));
    expect(computeRequestDigest(variants.emptyString))
      .toBe(digestOf('{"project_code":"","request":"q","turn_id":"t"}'));
  });

  it('pins the digest of an empty request object', () => {
    expect(computeRequestDigest({}))
      .toBe('44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a');
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('normalizes negative zero to 0 so it digests the same as 0', () => {
    expect(canonicalJson({ score: -0 })).toBe('{"score":0}');
    expect(computeRequestDigest({ score: -0 })).toBe(computeRequestDigest({ score: 0 }));
  });

  it('refuses undefined at the top level, inside arrays and in nested objects instead of dropping it', () => {
    // JSON.stringify would drop or rewrite these; the contract must not.
    expect(JSON.stringify([undefined])).toBe('[null]');
    expect(() => canonicalJson(undefined)).toThrow(TypeError);
    expect(() => canonicalJson([undefined])).toThrow('canonical JSON does not support undefined');
    expect(() => canonicalJson({ outer: { inner: undefined } }))
      .toThrow('canonical JSON does not support undefined');
    expect(() => computeRequestDigest({ request: 'q', project_code: undefined })).toThrow(TypeError);
  });

  it('keeps an empty error message and the default status in the JSON form', () => {
    expect(new JudgmentResolutionError('judgment_resolution_input_invalid', '').toJSON()).toEqual({
      name: 'JudgmentResolutionError', code: 'judgment_resolution_input_invalid', status: 400, message: ''
    });
  });
});
