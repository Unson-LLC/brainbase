import { describe, expect, it } from 'vitest';
import { handleKnowledgeEvidenceToolCall, knowledgeEvidenceTools } from '../src/knowledge-evidence-tools.js';

const EVIDENCE = 'brainbase_knowledge_evidence_record';
const PERSONAL = 'brainbase_personal_kg_answer_record';
const DIGEST = `sha256:${'0123456789abcdef'.repeat(4)}`;

type Schema = {
  type: string;
  additionalProperties: boolean;
  properties: Record<string, Record<string, unknown>>;
  required: string[];
};

function tool(name: string) {
  const found = knowledgeEvidenceTools.find((entry) => entry.name === name);
  if (!found) throw new Error(`tool ${name} is not defined`);
  return found;
}

function schemaOf(name: string): Schema {
  return tool(name).inputSchema as unknown as Schema;
}

function evidenceArgs(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { status: 'sufficient', reference_ids: ['dec-1'], reason: 'The decision body answers the question.', ...overrides };
}

function personalArgs(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { question_digest: DIGEST, status: 'resolved', reference_ids: ['pkg-1'], answer: 'Synthetic owner', reason: 'The cited record answers the question.', ...overrides };
}

function errorCode(result: unknown) {
  return (result as { status?: string; error?: { code?: string } } | null)?.error?.code;
}

describe('knowledgeEvidenceTools definitions', () => {
  it('defines exactly the two record tools with unique names and descriptions', () => {
    expect(knowledgeEvidenceTools.map((entry) => entry.name)).toEqual([EVIDENCE, PERSONAL]);
    expect(new Set(knowledgeEvidenceTools.map((entry) => entry.name)).size).toBe(knowledgeEvidenceTools.length);
    for (const entry of knowledgeEvidenceTools) {
      expect(entry.name).toMatch(/^[a-z0-9_]{1,64}$/);
      expect(typeof entry.description).toBe('string');
      expect(entry.description?.trim().length).toBeGreaterThan(0);
      expect(entry.annotations).toEqual({ readOnlyHint: true, destructiveHint: false });
    }
  });

  it('closes every input schema and requires every declared property', () => {
    for (const entry of knowledgeEvidenceTools) {
      const schema = entry.inputSchema as unknown as Schema;
      expect(schema.type).toBe('object');
      expect(schema.additionalProperties).toBe(false);
      expect([...schema.required].sort()).toEqual(Object.keys(schema.properties).sort());
      expect(new Set(schema.required).size).toBe(schema.required.length);
    }
  });

  it('declares the bounds that the handler enforces', () => {
    const evidence = schemaOf(EVIDENCE).properties;
    expect(evidence.status).toEqual({ type: 'string', enum: ['sufficient', 'insufficient'] });
    expect(evidence.reference_ids).toEqual({ type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1 } });
    expect(evidence.reason).toEqual({ type: 'string', minLength: 1, maxLength: 4000 });

    const personal = schemaOf(PERSONAL).properties;
    expect(personal.question_digest).toEqual({ type: 'string', pattern: '^sha256:[a-f0-9]{64}$' });
    expect(personal.status).toEqual({ type: 'string', enum: ['resolved', 'ambiguous', 'no_answer', 'conflicting', 'stale', 'unavailable'] });
    expect(personal.reference_ids).toEqual(evidence.reference_ids);
    expect(personal.answer).toEqual({ type: ['string', 'null'], maxLength: 4000 });
    expect(personal.reason).toEqual(evidence.reason);
  });

  it('accepts every status listed in each schema enum', async () => {
    for (const status of schemaOf(EVIDENCE).properties.status.enum as string[]) {
      expect((await handleKnowledgeEvidenceToolCall(EVIDENCE, evidenceArgs({ status })))?.status, status).toBe('ok');
    }
    for (const status of schemaOf(PERSONAL).properties.status.enum as string[]) {
      const args = status === 'resolved' ? personalArgs() : personalArgs({ status, answer: null });
      expect((await handleKnowledgeEvidenceToolCall(PERSONAL, args))?.status, status).toBe('ok');
    }
  });

  it('rejects a call that omits any schema-required property', async () => {
    for (const [name, build] of [[EVIDENCE, evidenceArgs], [PERSONAL, personalArgs]] as const) {
      for (const key of schemaOf(name).required) {
        if (name === PERSONAL && key === 'answer') continue; // omitted answer is normalized to null (checked below)
        const args = build();
        delete args[key];
        expect((await handleKnowledgeEvidenceToolCall(name, args))?.status, `${name} without ${key}`).toBe('error');
      }
    }
  });
});

describe('handleKnowledgeEvidenceToolCall unknown tool names', () => {
  it('returns null for names it does not own, even with valid-looking args', async () => {
    for (const name of ['', 'brainbase_knowledge_evidence', `${EVIDENCE} `, ` ${EVIDENCE}`, EVIDENCE.toUpperCase(), PERSONAL.replace('kg', 'KG'), 'toString', 'constructor', '__proto__', 'search']) {
      expect(await handleKnowledgeEvidenceToolCall(name, evidenceArgs()), JSON.stringify(name)).toBeNull();
      expect(await handleKnowledgeEvidenceToolCall(name, personalArgs()), JSON.stringify(name)).toBeNull();
    }
  });

  it('returns null for an unknown name without inspecting malformed args', async () => {
    await expect(handleKnowledgeEvidenceToolCall('unknown_tool', null as unknown as Record<string, unknown>)).resolves.toBeNull();
    await expect(handleKnowledgeEvidenceToolCall('unknown_tool', [] as unknown as Record<string, unknown>)).resolves.toBeNull();
  });
});

describe('brainbase_knowledge_evidence_record argument boundaries', () => {
  it('returns the assessment with its schema version and leaves the input untouched', async () => {
    const args = evidenceArgs();
    const snapshot = structuredClone(args);
    const result = await handleKnowledgeEvidenceToolCall(EVIDENCE, args);
    expect(result).toEqual({ status: 'ok', data: { schema_version: 'brainbase-knowledge-evidence-assessment-v1', ...snapshot } });
    expect(args).toEqual(snapshot);
  });

  it('allows insufficient with no references but not sufficient with none', async () => {
    expect((await handleKnowledgeEvidenceToolCall(EVIDENCE, evidenceArgs({ status: 'insufficient', reference_ids: [] })))?.status).toBe('ok');
    expect(errorCode(await handleKnowledgeEvidenceToolCall(EVIDENCE, evidenceArgs({ reference_ids: [] })))).toBe('knowledge_evidence_invalid');
  });

  it('accepts the exact length limits and rejects one past them', async () => {
    const hundred = Array.from({ length: 100 }, (_, index) => `ref-${index}`);
    expect((await handleKnowledgeEvidenceToolCall(EVIDENCE, evidenceArgs({ reference_ids: hundred })))?.status).toBe('ok');
    expect((await handleKnowledgeEvidenceToolCall(EVIDENCE, evidenceArgs({ reference_ids: [...hundred, 'ref-100'] })))?.status).toBe('error');
    expect((await handleKnowledgeEvidenceToolCall(EVIDENCE, evidenceArgs({ reason: 'r'.repeat(4000) })))?.status).toBe('ok');
    expect((await handleKnowledgeEvidenceToolCall(EVIDENCE, evidenceArgs({ reason: 'r'.repeat(4001) })))?.status).toBe('error');
  });

  it('rejects malformed values with a stable error code', async () => {
    const invalid: Record<string, unknown>[] = [
      evidenceArgs({ status: 'SUFFICIENT' }), evidenceArgs({ status: 'confirmed_absent' }), evidenceArgs({ status: '' }), evidenceArgs({ status: null }), evidenceArgs({ status: ['sufficient', 'insufficient'] }),
      evidenceArgs({ reason: '' }), evidenceArgs({ reason: ' \n\t ' }), evidenceArgs({ reason: 42 }), evidenceArgs({ reason: null }), evidenceArgs({ reason: ['why'] }),
      evidenceArgs({ reference_ids: 'dec-1' }), evidenceArgs({ reference_ids: null }), evidenceArgs({ reference_ids: { 0: 'dec-1', length: 1 } }),
      evidenceArgs({ reference_ids: [''] }), evidenceArgs({ reference_ids: ['  '] }), evidenceArgs({ reference_ids: [1] }), evidenceArgs({ reference_ids: [null] }),
      evidenceArgs({ reference_ids: ['dec-1', 'dec-1'] }),
      evidenceArgs({ extra: true }), evidenceArgs({ question_digest: DIGEST }), evidenceArgs({ answer: null }),
      {}, [] as unknown as Record<string, unknown>,
    ];
    for (const args of invalid) {
      const result = await handleKnowledgeEvidenceToolCall(EVIDENCE, args);
      expect(result?.status, JSON.stringify(args)).toBe('error');
      expect(errorCode(result)).toBe('knowledge_evidence_invalid');
      expect(result && 'data' in result).toBe(false);
    }
  });

  // Current behavior: status is compared through String(), so a one-element array
  // whose string form is an allowed value passes, although the schema requires a string.
  it('accepts a one-element array status because it is coerced with String()', async () => {
    const result = await handleKnowledgeEvidenceToolCall(EVIDENCE, evidenceArgs({ status: ['sufficient'] }));
    expect(result?.status).toBe('ok');
    expect(result && 'data' in result ? result.data.status : undefined).toEqual(['sufficient']);
  });

  // Current behavior: unlike the Personal KG branch, this branch has no object guard,
  // so null/undefined args reject with a TypeError instead of returning knowledge_evidence_invalid.
  it('rejects null and undefined args by throwing (no object guard on this branch)', async () => {
    await expect(handleKnowledgeEvidenceToolCall(EVIDENCE, null as unknown as Record<string, unknown>)).rejects.toBeInstanceOf(TypeError);
    await expect(handleKnowledgeEvidenceToolCall(EVIDENCE, undefined as unknown as Record<string, unknown>)).rejects.toBeInstanceOf(TypeError);
  });
});

describe('brainbase_personal_kg_answer_record argument boundaries', () => {
  it('returns a resolved answer with its schema version and leaves the input untouched', async () => {
    const args = personalArgs();
    const snapshot = structuredClone(args);
    expect(await handleKnowledgeEvidenceToolCall(PERSONAL, args)).toEqual({ status: 'ok', data: { schema_version: 'brainbase-personal-kg-answer-v1', ...snapshot } });
    expect(args).toEqual(snapshot);
  });

  it('normalizes a missing or blank answer to null for non-resolved statuses', async () => {
    for (const answer of [undefined, null, '', '   ']) {
      const args = personalArgs({ status: 'stale', reference_ids: [], answer });
      if (answer === undefined) delete args.answer;
      const result = await handleKnowledgeEvidenceToolCall(PERSONAL, args);
      expect(result?.status, String(answer)).toBe('ok');
      expect(result && 'data' in result ? result.data.answer : 'missing').toBeNull();
    }
  });

  it('returns personal_kg_answer_invalid for non-object args instead of throwing', async () => {
    for (const args of [null, undefined, [], 'text', 0]) {
      const result = await handleKnowledgeEvidenceToolCall(PERSONAL, args as unknown as Record<string, unknown>);
      expect(errorCode(result), JSON.stringify(args)).toBe('personal_kg_answer_invalid');
    }
  });

  it('checks the question digest pattern exactly', async () => {
    expect((await handleKnowledgeEvidenceToolCall(PERSONAL, personalArgs({ question_digest: `sha256:${'f'.repeat(64)}` })))?.status).toBe('ok');
    for (const question_digest of [`sha256:${'a'.repeat(63)}`, `sha256:${'a'.repeat(65)}`, `sha256:${'A'.repeat(64)}`, `SHA256:${'a'.repeat(64)}`, `sha256:${'g'.repeat(64)}`, ` ${DIGEST}`, `${DIGEST}\n`, 'a'.repeat(64), '', null, 123]) {
      expect((await handleKnowledgeEvidenceToolCall(PERSONAL, personalArgs({ question_digest })))?.status, JSON.stringify(question_digest)).toBe('error');
    }
  });

  it('accepts the exact length limits and rejects one past them', async () => {
    const hundred = Array.from({ length: 100 }, (_, index) => `pkg-${index}`);
    expect((await handleKnowledgeEvidenceToolCall(PERSONAL, personalArgs({ reference_ids: hundred })))?.status).toBe('ok');
    expect((await handleKnowledgeEvidenceToolCall(PERSONAL, personalArgs({ reference_ids: [...hundred, 'pkg-100'] })))?.status).toBe('error');
    expect((await handleKnowledgeEvidenceToolCall(PERSONAL, personalArgs({ reason: 'r'.repeat(4000) })))?.status).toBe('ok');
    expect((await handleKnowledgeEvidenceToolCall(PERSONAL, personalArgs({ reason: 'r'.repeat(4001) })))?.status).toBe('error');
  });

  // Current behavior: the schema declares answer maxLength 4000, but the handler does not
  // check answer length, so a longer resolved answer is accepted.
  it('does not enforce the schema answer maxLength in the handler', async () => {
    expect((await handleKnowledgeEvidenceToolCall(PERSONAL, personalArgs({ answer: 'a'.repeat(4000) })))?.status).toBe('ok');
    expect((await handleKnowledgeEvidenceToolCall(PERSONAL, personalArgs({ answer: 'a'.repeat(4001) })))?.status).toBe('ok');
  });

  // Current behavior: same String() coercion as the evidence branch. A one-element array
  // non-resolved status passes; ['resolved'] is still rejected because the resolved check is strict.
  it('coerces array status with String() except for the strict resolved check', async () => {
    expect((await handleKnowledgeEvidenceToolCall(PERSONAL, personalArgs({ status: ['no_answer'], reference_ids: [], answer: null })))?.status).toBe('ok');
    expect((await handleKnowledgeEvidenceToolCall(PERSONAL, personalArgs({ status: ['resolved'] })))?.status).toBe('error');
  });

  it('rejects malformed values with a stable error code', async () => {
    const invalid: Record<string, unknown>[] = [
      personalArgs({ status: 'sufficient' }), personalArgs({ status: 'RESOLVED' }), personalArgs({ status: null }),
      personalArgs({ reference_ids: [] }), personalArgs({ reference_ids: ['pkg-1', 'pkg-1'] }), personalArgs({ reference_ids: [' '] }), personalArgs({ reference_ids: [7] }), personalArgs({ reference_ids: 'pkg-1' }),
      personalArgs({ answer: 42 }), personalArgs({ answer: { text: 'x' } }), personalArgs({ answer: null }), personalArgs({ answer: '\t' }),
      personalArgs({ status: 'conflicting', answer: 'Synthetic owner' }), personalArgs({ status: 'unavailable', answer: 0 }), personalArgs({ status: 'ambiguous', answer: false }),
      personalArgs({ reason: '' }), personalArgs({ reason: '  ' }), personalArgs({ reason: 1 }),
      personalArgs({ extra: true }), personalArgs({ schema_version: 'brainbase-personal-kg-answer-v1' }),
      {},
    ];
    for (const args of invalid) {
      const result = await handleKnowledgeEvidenceToolCall(PERSONAL, args);
      expect(errorCode(result), JSON.stringify(args)).toBe('personal_kg_answer_invalid');
      expect(result && 'data' in result).toBe(false);
    }
  });
});
