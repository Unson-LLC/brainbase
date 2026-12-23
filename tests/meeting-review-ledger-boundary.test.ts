import { describe, expect, it, vi } from 'vitest';

import {
  MEETING_REVIEW_HUMAN_STEP_DEFINITIONS,
  MEETING_REVIEW_OUTPUT_DEFINITIONS,
} from '../src/meeting-automation.js';
import type {
  MeetingAutomationRuntimeClaimRequest,
  MeetingAutomationRuntimeRecord,
} from '../src/meeting-automation-runtime.js';
import {
  buildMeetingReviewLedgerEntry,
  createMeetingReviewLedger,
  type MeetingReviewLedgerEntry,
  type MeetingReviewLedgerRepository,
} from '../src/meeting-review-ledger.js';

const ALL_DEFINITIONS = [...MEETING_REVIEW_OUTPUT_DEFINITIONS, ...MEETING_REVIEW_HUMAN_STEP_DEFINITIONS];
const LOOP_INTENT_KEYS = Array.from(new Set(ALL_DEFINITIONS.map(definition => definition.loop_intent_key)));
const SCOPE = { org_id: 'org-synthetic', project_id: 'project-synthetic' };

function intentId(key: string): string {
  return `intent-${key}`;
}

function makeRecord(overrides: {
  record_id?: string;
  loop_intent_ids?: unknown;
  verified_loop_intents?: readonly string[];
  review_package?: Record<string, unknown>;
} = {}): MeetingAutomationRuntimeRecord {
  const loopIntentIds = Object.fromEntries(LOOP_INTENT_KEYS.map(key => [key, intentId(key)]));
  const reviewPackage: Record<string, unknown> = overrides.review_package ?? {
    meeting_note_summary: { title: 'Synthetic weekly review' },
    task_candidates: [{ title: 'Prepare synthetic proposal' }],
    decision_candidates: [{ title: 'Adopt synthetic process' }],
    follow_up_draft: { body: 'Synthetic draft only' },
    promotion_candidates: [{ title: 'Synthetic candidate' }],
    loop_intent_ids: 'loop_intent_ids' in overrides ? overrides.loop_intent_ids : loopIntentIds,
  };
  return {
    record_id: overrides.record_id ?? 'rec-1',
    idempotency_key: 'idem-1',
    fingerprint: 'fp-1',
    org_id: SCOPE.org_id,
    project_id: SCOPE.project_id,
    state: 'waiting_human',
    review_package: reviewPackage,
    verified_loop_intents: overrides.verified_loop_intents ?? LOOP_INTENT_KEYS.map(intentId),
    created_at: '2026-01-01T00:00:00.000Z',
    actor_id: null,
  };
}

function withLoopIntentIds(patch: Record<string, unknown>) {
  return { ...Object.fromEntries(LOOP_INTENT_KEYS.map(key => [key, intentId(key)])), ...patch };
}

describe('buildMeetingReviewLedgerEntry: shaping a runtime record into a ledger entry', () => {
  it('keeps the record and builds one output and one human step per definition, in definition order', () => {
    const record = makeRecord();
    const entry = buildMeetingReviewLedgerEntry(record);

    expect(entry.record).toBe(record);
    expect(entry.outputs.map(output => output.id)).toEqual(
      MEETING_REVIEW_OUTPUT_DEFINITIONS.map(definition => `rec-1:${definition.id}`),
    );
    expect(entry.human_steps.map(step => step.id)).toEqual(
      MEETING_REVIEW_HUMAN_STEP_DEFINITIONS.map(definition => `rec-1:${definition.id}`),
    );
  });

  it('marks outputs waiting_human with their package payload and steps pending, keeping definition fields', () => {
    const record = makeRecord();
    const entry = buildMeetingReviewLedgerEntry(record);

    MEETING_REVIEW_OUTPUT_DEFINITIONS.forEach((definition, index) => {
      const output = entry.outputs[index];
      expect(output).toMatchObject({
        title: definition.title,
        type: definition.type,
        package_key: definition.package_key,
        loop_intent_key: definition.loop_intent_key,
        write_back_target: definition.write_back_target,
        loop_intent_id: intentId(definition.loop_intent_key),
        status: 'waiting_human',
      });
      expect(output.payload).toBe(record.review_package[definition.package_key]);
    });

    MEETING_REVIEW_HUMAN_STEP_DEFINITIONS.forEach((definition, index) => {
      const step = entry.human_steps[index];
      expect(step).toMatchObject({
        step_type: definition.step_type,
        prompt: definition.prompt,
        reason: definition.reason,
        write_back_target: definition.write_back_target,
        loop_intent_key: definition.loop_intent_key,
        loop_intent_id: intentId(definition.loop_intent_key),
        status: 'pending',
      });
      expect(step.protects).toEqual(definition.protects);
      expect(step).not.toHaveProperty('payload');
    });
  });

  it('does not copy extra review_package keys into the entry outputs', () => {
    const record = makeRecord();
    const entry = buildMeetingReviewLedgerEntry({
      ...record,
      review_package: { ...record.review_package, unrelated_key: { secret: 'not-an-output' } },
    });

    expect(entry.outputs).toHaveLength(MEETING_REVIEW_OUTPUT_DEFINITIONS.length);
    expect(JSON.stringify(entry.outputs)).not.toContain('not-an-output');
  });

  it('trims surrounding whitespace from a loop intent id before matching verified intents', () => {
    const key = MEETING_REVIEW_OUTPUT_DEFINITIONS[0].loop_intent_key;
    const record = makeRecord({ loop_intent_ids: withLoopIntentIds({ [key]: `  ${intentId(key)}\t` }) });

    const entry = buildMeetingReviewLedgerEntry(record);

    expect(entry.outputs[0].loop_intent_id).toBe(intentId(key));
  });

  it('uses the record_id verbatim as the id prefix, even when empty (current behavior)', () => {
    const entry = buildMeetingReviewLedgerEntry(makeRecord({ record_id: '' }));

    expect(entry.outputs[0].id).toBe(`:${MEETING_REVIEW_OUTPUT_DEFINITIONS[0].id}`);
  });
});

describe('buildMeetingReviewLedgerEntry: missing fields', () => {
  it('fails on the first output loop intent when loop_intent_ids is absent', () => {
    const record = makeRecord({ loop_intent_ids: undefined });

    expect(() => buildMeetingReviewLedgerEntry(record)).toThrow(TypeError);
    expect(() => buildMeetingReviewLedgerEntry(record)).toThrow(
      `Unverified meeting review loop intent: ${MEETING_REVIEW_OUTPUT_DEFINITIONS[0].loop_intent_key}`,
    );
  });

  it.each([
    ['missing key', undefined],
    ['null', null],
    ['number', 42],
    ['empty string', ''],
    ['whitespace only', '   '],
    ['object', { id: 'intent' }],
  ])('rejects a loop intent id that is %s', (_label, value) => {
    const key = 'post_meeting_follow_up_message';
    const patch = withLoopIntentIds({ [key]: value });
    if (value === undefined) delete patch[key];

    expect(() => buildMeetingReviewLedgerEntry(makeRecord({ loop_intent_ids: patch }))).toThrow(
      `Unverified meeting review loop intent: ${key}`,
    );
  });

  it('rejects a well-formed loop intent id that is not in verified_loop_intents', () => {
    const key = 'meeting_note_to_tasks';
    const verified = LOOP_INTENT_KEYS.filter(k => k !== key).map(intentId);

    expect(() => buildMeetingReviewLedgerEntry(makeRecord({ verified_loop_intents: verified }))).toThrow(
      `Unverified meeting review loop intent: ${key}`,
    );
  });

  it('rejects everything when verified_loop_intents is empty', () => {
    expect(() => buildMeetingReviewLedgerEntry(makeRecord({ verified_loop_intents: [] }))).toThrow(TypeError);
  });

  it('does not trim verified_loop_intents: a padded verified entry does not match a clean id', () => {
    const key = MEETING_REVIEW_OUTPUT_DEFINITIONS[0].loop_intent_key;
    const verified = LOOP_INTENT_KEYS.map(k => (k === key ? ` ${intentId(k)} ` : intentId(k)));

    expect(() => buildMeetingReviewLedgerEntry(makeRecord({ verified_loop_intents: verified }))).toThrow(
      `Unverified meeting review loop intent: ${key}`,
    );
  });

  it('leaves the payload undefined, without throwing, when an output package key is missing', () => {
    const base = makeRecord();
    const { follow_up_draft: _dropped, ...rest } = base.review_package;
    const entry = buildMeetingReviewLedgerEntry({ ...base, review_package: rest });

    const followUp = entry.outputs.find(output => output.package_key === 'follow_up_draft');
    expect(followUp).toBeDefined();
    expect(followUp?.payload).toBeUndefined();
    expect(followUp?.status).toBe('waiting_human');
  });
});

describe('createMeetingReviewLedger: persistence and record lookup boundaries', () => {
  function makeRepository(overrides: Partial<MeetingReviewLedgerRepository> = {}) {
    const saved: MeetingReviewLedgerEntry[] = [];
    const repository: MeetingReviewLedgerRepository = {
      claimOrReplay: vi.fn(async (request: MeetingAutomationRuntimeClaimRequest) => ({
        status: 'replayed' as const,
        execution: { record: makeRecord(), attempts: 1, workflow: null, knowledge: null },
        request,
      })),
      readback: vi.fn(async () => null),
      saveEntry: vi.fn(async (entry: MeetingReviewLedgerEntry) => {
        saved.push(entry);
        return entry.record;
      }),
      ...overrides,
    };
    return { repository, saved };
  }

  it('save builds the ledger entry, writes it once via saveEntry and returns the repository result', async () => {
    const { repository, saved } = makeRepository();
    const ledger = createMeetingReviewLedger(repository);
    const record = makeRecord();

    const result = await ledger.save(record);

    expect(repository.saveEntry).toHaveBeenCalledTimes(1);
    expect(saved[0]).toEqual(buildMeetingReviewLedgerEntry(record));
    expect(saved[0].record).toBe(record);
    expect(result).toBe(record);
  });

  it('save throws before writing when a loop intent is unverified', () => {
    const { repository } = makeRepository();
    const ledger = createMeetingReviewLedger(repository);

    expect(() => ledger.save(makeRecord({ verified_loop_intents: [] }))).toThrow(TypeError);
    expect(repository.saveEntry).not.toHaveBeenCalled();
  });

  it('save propagates a saveEntry failure unchanged', async () => {
    const failure = Object.assign(new Error('synthetic write failure'), { retryable: true });
    const { repository } = makeRepository({ saveEntry: vi.fn(async () => { throw failure; }) });
    const ledger = createMeetingReviewLedger(repository);

    await expect(ledger.save(makeRecord())).rejects.toBe(failure);
  });

  it('readback forwards the record id and scope and passes null through for an unknown record', async () => {
    const { repository } = makeRepository();
    const ledger = createMeetingReviewLedger(repository);

    await expect(ledger.readback('missing-record', SCOPE)).resolves.toBeNull();
    expect(repository.readback).toHaveBeenCalledWith('missing-record', SCOPE);
  });

  it('readback returns the stored record as is', async () => {
    const record = makeRecord({ record_id: 'rec-known' });
    const { repository } = makeRepository({ readback: vi.fn(async () => record) });
    const ledger = createMeetingReviewLedger(repository);

    await expect(ledger.readback('rec-known', SCOPE)).resolves.toBe(record);
  });

  it('claimOrReplay forwards the request object unchanged', async () => {
    const { repository } = makeRepository();
    const ledger = createMeetingReviewLedger(repository);
    const request: MeetingAutomationRuntimeClaimRequest = {
      idempotency_key: 'idem-1',
      fingerprint: 'fp-1',
      scope: SCOPE,
      execute: () => ({ record: makeRecord(), attempts: 1, workflow: null, knowledge: null }),
    };

    const result = await ledger.claimOrReplay(request);

    expect(repository.claimOrReplay).toHaveBeenCalledWith(request);
    expect(result.status).toBe('replayed');
  });

  it('findByIdempotencyKey is undefined when the repository does not provide it', () => {
    const { repository } = makeRepository();

    expect(createMeetingReviewLedger(repository).findByIdempotencyKey).toBeUndefined();
  });

  it('findByIdempotencyKey stays bound to the repository instance', async () => {
    const record = makeRecord();
    class Repo {
      private readonly records = new Map([['idem-1', record]]);
      claimOrReplay = vi.fn();
      readback = vi.fn(async () => null);
      saveEntry = vi.fn();
      async findByIdempotencyKey(key: string) {
        return this.records.get(key) ?? null;
      }
    }
    const ledger = createMeetingReviewLedger(new Repo() as unknown as MeetingReviewLedgerRepository);
    const find = ledger.findByIdempotencyKey;

    await expect(find?.('idem-1', SCOPE)).resolves.toBe(record);
    await expect(find?.('idem-unknown', SCOPE)).resolves.toBeNull();
  });
});
