import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  JUDGMENT_HISTORY_CONTRACT_VERSION,
  canonicalJson,
  createJudgmentHistoryReader,
  createLocalJudgmentHistoryFeedbackWriter,
  createLocalJudgmentHistorySource,
  mapWithConcurrencyLimit,
  type JudgmentHistoryRecord
} from '../src/judgment-history.js';
import { createJudgmentHistoryHttpHandler } from '../src/judgment-history-http.js';

const roots: string[] = [];
const servers: Server[] = [];

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function adoption(sessionRef: string, turnId: string, resolutionId: string, options: Record<string, unknown> = {}): Record<string, unknown> {
  const request = {
    request: `request-${resolutionId}`,
    turn_id: turnId,
    conversation_context: {
      schema_version: 'brainbase-conversation-context-v1',
      session_ref: sessionRef,
      messages: [],
      prior_receipts: [],
      runtime: { host: 'test', model: null, permission_mode: null, project_binding: null },
      instruction_bindings: [],
      completeness: 'complete',
      source_digest: 'source'
    }
  };
  const receipt = {
    resolution_id: resolutionId,
    resolved_at: '2026-10-07T01:00:00.000Z',
    turn_id: turnId,
    status: 'resolved',
    ...(options.receipt ?? {})
  };
  return {
    schema_version: 'brainbase-judgment-adoption-v2',
    accepted_at: '2026-10-07T01:00:01.000Z',
    request_text_digest: digest(request.request),
    request,
    receipt,
    receipt_digest: digest(canonicalJson(receipt)),
    ...(options.public_judgment ? { public_judgment: options.public_judgment } : {}),
    ...(options.execution ? { execution: options.execution } : {}),
    owner_audit: { decision: `decision-${resolutionId}` }
  };
}

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'brainbase-history-'));
  roots.push(root);
  return root;
}

async function save(root: string, sessionRef: string, name: string, value: unknown): Promise<void> {
  const directory = join(root, sessionRef);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, name), `${JSON.stringify(value)}\n`);
}

function finalArtifact(sessionRef: string, turnId: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  const withoutDigest = {
    schema_version: 'brainbase-judgment-final-v1',
    session_ref: sessionRef,
    turn_id: turnId,
    finalized_at: '2026-10-07T02:00:00.000Z',
    initial_receipt_digest: 'receipt-digest',
    event_count: 0,
    event_set_digest: digest(canonicalJson([])),
    answer_digest: 'answer-digest',
    completion_status: 'complete',
    ...fields
  };
  return { ...withoutDigest, final_digest: digest(canonicalJson(withoutDigest)) };
}

function hostV2Artifacts(sessionRef: string, turnId: string): {
  readonly key: string;
  readonly episode: Record<string, unknown>;
  readonly event: Record<string, unknown>;
  readonly final: Record<string, unknown>;
} {
  const contextWithoutDigest = {
    schema_version: 'brainbase-conversation-context-v1',
    session_ref: sessionRef,
    messages: [],
    prior_receipts: [],
    runtime: { host: 'codex', model: null, permission_mode: null, project_binding: 'project-host' },
    instruction_bindings: [],
    completeness: 'complete'
  };
  const context = {
    ...contextWithoutDigest,
    source_digest: digest(canonicalJson(contextWithoutDigest))
  };
  const turnInput = {
    request: 'host request',
    turn_id: turnId,
    project_code: 'project-host',
    conversation_context: context
  };
  const receipt = {
    resolution_id: 'host-resolution-1',
    status: 'resolved',
    turn_id: turnId,
    project_code: 'project-host',
    request_digest: digest(canonicalJson(turnInput)),
    context_digest: digest(canonicalJson(context)),
    host_binding: { status: 'managed' },
    active_node_definitions: [],
    classification: { action_kind: 'none' },
    selected_dag_ids: []
  };
  const displayLine = '🧠 判断参照: 「host request」を参照 → 通常回答 ✓';
  const ownerAudit = {
    schema_version: 'brainbase-owner-audit-v1',
    source_receipt_digest: digest(canonicalJson(receipt)),
    display_line: displayLine,
    text_digest: digest(displayLine),
    decision: '通常回答'
  };
  const auditContract = {
    schema_version: 'brainbase-owner-audit-contract-v1',
    zero_call_display_line: null,
    zero_call_display_line_digest: null,
    repair_body_policy: 'host_projection'
  };
  const episode = {
    schema_version: 'brainbase-judgment-episode-v1',
    state: 'open',
    episode_origin: 'user_prompt_submit',
    route_application: 'pre_generation',
    started_at: '2026-10-07T01:00:00.000Z',
    request_text_digest: digest(turnInput.request),
    turn_input: turnInput,
    initial_route_receipt_digest: digest(canonicalJson(receipt)),
    initial_route_receipt: receipt,
    owner_audit: ownerAudit,
    audit_contract: auditContract
  };
  const event = {
    schema_version: 'brainbase-judgment-tool-event-v1',
    recorded_at: '2026-10-07T01:30:00.000Z',
    event_sequence: 0,
    tool_name: 'mcp__brainbase__brainbase_resolve_turn',
    tool_use_id: 'host-tool-use-1',
    event_kind: 'turn_resolution',
    success: true,
    satisfies: ['judgment.resolve_turn'],
    input_digest: digest(canonicalJson({ request: turnInput.request })),
    response_digest: digest(canonicalJson(receipt)),
    event_fingerprint: digest('host-event-fingerprint-1'),
    display_line: displayLine
  };
  const final = {
    schema_version: 'brainbase-judgment-episode-final-v2',
    execution_outcome_schema_version: 'judgment_execution_outcome.v1',
    finalized_at: '2026-10-07T02:00:00.000Z',
    completion_status: 'complete',
    protocol_status: 'audit_protocol_complete',
    stop_decision: { protocol_status: 'complete' },
    content_verification_status: 'not_required',
    knowledge_evidence: { status: 'not_required' },
    initial_route_receipt_digest: episode.initial_route_receipt_digest,
    event_count: 1,
    qualifying_event_count: 1,
    event_set_digest: digest(canonicalJson([{
      event_sequence: event.event_sequence,
      event_fingerprint: event.event_fingerprint
    }])),
    owner_audit_complete: true,
    owner_audit_line_count: 1,
    owner_audit_source: 'assistant_answer',
    assistant_audit_prefix_matched: true,
    autonomy_compliance_status: 'not_required',
    answer_digest: null
  };
  return { key: digest(turnId), episode, event, final };
}
async function saveHostV2Artifacts(
  root: string,
  sessionRef: string,
  artifacts: ReturnType<typeof hostV2Artifacts>,
  options: { event?: Record<string, unknown>; final?: Record<string, unknown>; eventFile?: string } = {}
): Promise<void> {
  const event = options.event ?? artifacts.event;
  const final = options.final ?? artifacts.final;
  await save(root, sessionRef, `${artifacts.key}.episode.json`, artifacts.episode);
  await save(root, sessionRef, `${artifacts.key}.turn-input.json`, artifacts.episode.turn_input);
  await save(root, sessionRef, `${artifacts.key}.final.json`, final);
  const events = join(root, sessionRef, `${artifacts.key}.events`);
  await mkdir(events, { recursive: true });
  const eventFile = options.eventFile ?? digest(String(event.tool_use_id));
  await writeFile(join(events, `${eventFile}.json`), `${JSON.stringify(event)}\n`);
}

function legacyEvent(sessionRef: string, turnId: string, displayLine?: string): Record<string, unknown> {
  const withoutDigest = {
    schema_version: 'brainbase-judgment-tool-event-v1',
    session_ref: sessionRef,
    turn_id: turnId,
    recorded_at: '2026-10-07T01:30:00.000Z',
    sequence: 1,
    tool_name: 'mcp__brainbase__brainbase_resolve_turn',
    tool_use_id: 'legacy-tool-use-1',
    tool_input: { request: 'legacy request' },
    tool_response: { status: 'resolved' },
    audit_kind: 'search',
    success: true,
    satisfies: ['judgment.search'],
    event_fingerprint: 'legacy-event-fingerprint',
    ...(displayLine === undefined ? {} : { display_line: displayLine })
  };
  return { ...withoutDigest, event_digest: digest(canonicalJson(withoutDigest)) };
}


afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('judgment history common reader', () => {
  it('returns an unavailable state for a missing journal and confirmed empty for an empty one', async () => {
    const missing = await makeRoot();
    await rm(missing, { recursive: true, force: true });
    const missingHome = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root: missing })
    }).home();
    expect(missingHome.status).toBe('unavailable');
    expect(missingHome.records).toBeNull();
    expect(missingHome.coverage.complete).toBe(false);

    const empty = await makeRoot();
    const emptyHome = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root: empty })
    }).home();
    expect(emptyHome.status).toBe('available');
    expect(emptyHome.records).toEqual([]);
    expect(emptyHome.coverage).toMatchObject({ complete: true, total: 0 });
  });

  it('projects a valid adoption without exposing request text, and keeps missing collections null', async () => {
    const root = await makeRoot();
    const sessionRef = 'a'.repeat(64);
    await save(root, sessionRef, `${'b'.repeat(64)}.json`, adoption(sessionRef, 'turn-1', 'resolution-1', {
      receipt: { project_code: 'project-a', entrypoint: 'mana' },
      public_judgment: {
        summary: 'Use the approved path',
        reason: 'The current project scope requires it',
        selected_references: [{ ref: 'frame-1', kind: 'frame', version: 'v2', digest: 'd1', why: 'scope', usage: 'selection', availability: 'recorded' }],
        alternatives: [{ label: 'Other path', evaluation: 'not compatible', adopted: false }]
      },
      execution: { status: 'completed', result_summary: 'Saved', outcome_status: 'unconfirmed' }
    }));
    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root })
    }).home();
    expect(home.contract_version).toBe(JUDGMENT_HISTORY_CONTRACT_VERSION);
    expect(home.records).toHaveLength(1);
    const record = home.records?.[0] as JudgmentHistoryRecord;
    expect(record.entrypoint).toBe('mana');
    expect(record.project_code).toBe('project-a');
    expect(record.judgment.selected_references?.[0]).toMatchObject({ ref: 'frame-1', version: 'v2' });
    expect(record.judgment.alternatives?.[0]).toMatchObject({ label: 'Other path', adopted: false });
    expect(record.execution).toMatchObject({ status: 'completed', outcome_status: 'unconfirmed' });
    expect(record.missing_fields).not.toContain('judgment.selected_references');
    expect(record.missing_fields).not.toContain('judgment.alternatives');
    expect(record).not.toHaveProperty('request');
    expect(record).not.toHaveProperty('owner_audit');
  });

  it('marks malformed candidate records partial and leaves unrecorded fields null', async () => {
    const root = await makeRoot();
    const sessionRef = 'c'.repeat(64);
    await save(root, sessionRef, `${'d'.repeat(64)}.json`, adoption(sessionRef, 'turn-1', 'resolution-2'));
    await save(root, sessionRef, `${'e'.repeat(64)}.json`, { malformed: true });
    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root })
    }).home();
    expect(home.status).toBe('partial');
    expect(home.records).toHaveLength(1);
    const record = home.records?.[0] as JudgmentHistoryRecord;
    expect(record.judgment.selected_references).toBeNull();
    expect(record.judgment.alternatives).toBeNull();
    expect(record.execution.status).toBe('unknown');
    expect(record.missing_fields).toEqual(expect.arrayContaining([
      'entrypoint',
      'judgment.selected_references',
      'judgment.alternatives',
      'execution.status'
    ]));
    expect(home.coverage.total).toBeNull();
  });

  it('binds pagination to filters and enforces project authorization', async () => {
    const root = await makeRoot();
    const sessionRef = 'f'.repeat(64);
    for (const [index, project] of ['project-a', 'project-a', 'project-b'].entries()) {
      await save(root, sessionRef, `${String(index + 1).padStart(64, '0')}.json`, adoption(sessionRef, `turn-${index}`, `resolution-${index}`, {
        receipt: { project_code: project }
      }));
    }
    const reader = createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root }),
      authorizeProject: (project) => project === 'project-a'
    });
    const first = await reader.home({ project: 'project-a', limit: 1 });
    expect(first.records).toHaveLength(1);
    expect(first.coverage.total).toBe(2);
    expect(first.pagination.next_cursor).toBeTruthy();
    const second = await reader.home({ project: 'project-a', limit: 1, cursor: first.pagination.next_cursor! });
    expect(second.records).toHaveLength(1);
    await expect(reader.home({ project: 'project-b' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(reader.home({ project: 'project-a', cursor: first.pagination.next_cursor!, entrypoint: 'mana' })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('authorizes every project in an unfiltered home and denies unknown project bindings', async () => {
    const root = await makeRoot();
    const sessionRef = 'g'.repeat(64);
    await save(root, sessionRef, `${'1'.repeat(64)}.json`, adoption(sessionRef, 'turn-a1', 'resolution-a1', {
      receipt: { project_code: 'project-a' }
    }));
    await save(root, sessionRef, `${'2'.repeat(64)}.json`, adoption(sessionRef, 'turn-a2', 'resolution-a2', {
      receipt: { project_code: 'project-a' }
    }));
    await save(root, sessionRef, `${'3'.repeat(64)}.json`, adoption(sessionRef, 'turn-b', 'resolution-b', {
      receipt: { project_code: 'project-b' }
    }));
    await save(root, sessionRef, `${'4'.repeat(64)}.json`, adoption(sessionRef, 'turn-unknown', 'resolution-unknown'));
    const reader = createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root }),
      authorizeProject: (project) => project === 'project-a'
    });
    const home = await reader.home();
    expect(home.records?.map((record) => record.project_code)).toEqual(['project-a', 'project-a']);
    expect(home.records?.some((record) => record.record_id === 'resolution-b')).toBe(false);
    expect(home.status).toBe('partial');
    expect(home.coverage).toMatchObject({ complete: false, total: null, reason: 'project_scope_unverified' });
    await expect(reader.detail('resolution-b')).rejects.toMatchObject({ statusCode: 403 });
    const writer = createLocalJudgmentHistoryFeedbackWriter({ root, reader });
    await expect(writer({
      record_id: 'resolution-b',
      event_id: 'event-b',
      kind: 'feedback',
      content: { summary: 'outside project' }
    })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('requires Host adoption bindings and rejects unbound schema-less or digest-less finals while allowing a bound canonical final without final_digest', async () => {
    const root = await makeRoot();
    const sessionRef = 'h'.repeat(64);
    const missingSchema = adoption(sessionRef, 'turn-missing-schema', 'resolution-missing-schema');
    delete missingSchema.schema_version;
    await save(root, sessionRef, `${'5'.repeat(64)}.json`, missingSchema);

    const missingFinalSchema = finalArtifact(sessionRef, 'turn-missing-final-schema');
    delete missingFinalSchema.schema_version;
    await save(root, sessionRef, 'turn-missing-final-schema.final.json', missingFinalSchema);

    const missingFinalDigest = finalArtifact(sessionRef, 'turn-missing-final-digest');
    delete missingFinalDigest.final_digest;
    await save(root, sessionRef, 'turn-missing-final-digest.final.json', missingFinalDigest);

    const boundTurn = 'turn-bound-canonical';
    const boundKey = digest(boundTurn);
    const boundAdoption = adoption(sessionRef, boundTurn, 'resolution-bound');
    await save(root, sessionRef, `${boundKey}.json`, boundAdoption);
    const boundFinal = finalArtifact(sessionRef, boundTurn, {
      initial_receipt_digest: digest(canonicalJson(boundAdoption.receipt))
    });
    delete boundFinal.final_digest;
    await save(root, sessionRef, `${boundKey}.final.json`, boundFinal);

    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root })
    }).home();
    expect(home.status).toBe('partial');
    expect(home.records).toHaveLength(1);
    expect(home.records?.[0].record_id).toBe('resolution-bound');
    expect(home.coverage.total).toBeNull();
  });

  it('rejects a week cursor after the JST Monday effective-period boundary', async () => {
    const root = await makeRoot();
    const sessionRef = 'i'.repeat(64);
    await save(root, sessionRef, `${'7'.repeat(64)}.json`, adoption(sessionRef, 'turn-week-1', 'resolution-week-1'));
    await save(root, sessionRef, `${'8'.repeat(64)}.json`, adoption(sessionRef, 'turn-week-2', 'resolution-week-2'));
    let currentNow = new Date('2026-10-11T14:59:00.000Z');
    const reader = createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root }),
      now: () => currentNow
    });
    const beforeBoundary = await reader.home({ period: 'week', limit: 1 });
    expect(beforeBoundary.pagination.next_cursor).toBeTruthy();
    currentNow = new Date('2026-10-11T15:00:00.000Z');
    await expect(reader.home({
      period: 'week',
      limit: 1,
      cursor: beforeBoundary.pagination.next_cursor!
    })).rejects.toMatchObject({ statusCode: 400, code: 'invalid_cursor' });
  });

  it('projects a normal final without a value-proof sidecar and binds turn refs with a slash', async () => {
    const root = await makeRoot();
    const sessionRef = '1'.repeat(64);
    await save(root, sessionRef, 'turn-1.final.json', finalArtifact(sessionRef, 'turn-1', {
      project_code: 'project-final',
      entrypoint: 'codex',
      public_judgment: {
        status: 'resolved',
        summary: 'Final selection',
        reason: 'Recorded public reason',
        selected_references: [{ ref: 'frame-1', kind: 'frame', version: 'v1', digest: 'digest-1', why: 'scope', usage: 'selected', availability: 'recorded' }]
      }
    }));
    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root })
    }).home();
    expect(home.status).toBe('available');
    expect(home.records).toHaveLength(1);
    expect(home.records?.[0]).toMatchObject({
      entrypoint: 'codex',
      project_code: 'project-final',
      turn_ref: expect.stringContaining('/'),
      judgment: { status: 'resolved', summary: 'Final selection' },
      execution: { status: 'completed', outcome_status: 'unknown' }
    });
  });

  it('reads the Host v2 episode, event sequence, and final binding without a value-proof sidecar', async () => {
    const root = await makeRoot();
    const sessionRef = 'h'.repeat(64);
    const turnId = 'host-turn-v2';
    const artifacts = hostV2Artifacts(sessionRef, turnId);
    await save(root, sessionRef, `${artifacts.key}.episode.json`, artifacts.episode);
    await save(root, sessionRef, `${artifacts.key}.turn-input.json`, artifacts.episode.turn_input);
    await save(root, sessionRef, `${artifacts.key}.final.json`, artifacts.final);
    await mkdir(join(root, sessionRef, `${artifacts.key}.events`), { recursive: true });
    await writeFile(
      join(root, sessionRef, `${artifacts.key}.events`, `${digest(String(artifacts.event.tool_use_id))}.json`),
      `${JSON.stringify(artifacts.event)}\n`
    );

    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root, entrypoint: 'codex' })
    }).home();

    expect(home.status).toBe('available');
    expect(home.records).toHaveLength(1);
    expect(home.records?.[0]).toMatchObject({
      record_id: 'host-resolution-1',
      entrypoint: 'codex',
      project_code: 'project-host',
      execution: { status: 'completed' },
      turn_ref: `${sessionRef}/${artifacts.key}`
    });
  });

  it('accepts a Host v2 final bound to the effective resolver contract', async () => {
    const root = await makeRoot();
    const sessionRef = 'j'.repeat(64);
    const turnId = 'host-turn-effective-route';
    const artifacts = hostV2Artifacts(sessionRef, turnId);
    const bootstrapReceipt = artifacts.episode.initial_route_receipt as Record<string, unknown>;
    const effectiveReceipt = {
      ...bootstrapReceipt,
      resolution_id: 'host-resolution-effective',
      request_digest: digest('effective-turn-request'),
      context_digest: bootstrapReceipt.context_digest,
      host_binding: { status: 'managed' },
      active_node_definitions: []
    };
    const event = {
      ...artifacts.event,
      display_line: null,
      safe_metadata: { turn_contract: effectiveReceipt }
    };
    const final = {
      ...artifacts.final,
      initial_route_receipt_digest: digest(canonicalJson(effectiveReceipt)),
      event_set_digest: digest(canonicalJson([{
        event_sequence: event.event_sequence,
        event_fingerprint: event.event_fingerprint
      }]))
    };
    await save(root, sessionRef, `${artifacts.key}.episode.json`, artifacts.episode);
    await save(root, sessionRef, `${artifacts.key}.turn-input.json`, artifacts.episode.turn_input);
    await save(root, sessionRef, `${artifacts.key}.final.json`, final);
    await mkdir(join(root, sessionRef, `${artifacts.key}.events`), { recursive: true });
    await writeFile(
      join(root, sessionRef, `${artifacts.key}.events`, `${digest(String(event.tool_use_id))}.json`),
      `${JSON.stringify(event)}\n`
    );

    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root, entrypoint: 'codex' })
    }).home();

    expect(home.status).toBe('available');
    expect(home.records).toHaveLength(1);
    expect(home.records?.[0].execution.status).toBe('completed');
  });


  it.each([
    ['null', null],
    ['omitted', undefined]
  ] as const)('accepts a Host v2 event with a $0 display_line value', async (_label, displayLine) => {
    const root = await makeRoot();
    const sessionRef = 'v'.repeat(64);
    const artifacts = hostV2Artifacts(sessionRef, `host-v2-display-${_label}`);
    const event = {
      ...artifacts.event,
      event_kind: 'execution',
      ...(displayLine === undefined ? {} : { display_line: displayLine })
    };
    await saveHostV2Artifacts(root, sessionRef, artifacts, { event });

    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root, entrypoint: 'codex' })
    }).home();

    expect(home.status).toBe('available');
    expect(home.records).toHaveLength(1);
    expect(home.records?.[0].execution.status).toBe('completed');
  });

  const malformedDisplayLines: Array<[string, unknown]> = [
    ['object', { display: 'invalid' }],
    ['array', ['invalid']],
    ['empty', '']
  ];

  it.each(malformedDisplayLines)('rejects a Host v2 event with malformed display_line: %s', async (_label, displayLine) => {
    const root = await makeRoot();
    const sessionRef = 'w'.repeat(64);
    const artifacts = hostV2Artifacts(sessionRef, `host-v2-malformed-${_label}`);
    const event = { ...artifacts.event, event_kind: 'execution', display_line: displayLine };
    await saveHostV2Artifacts(root, sessionRef, artifacts, { event });

    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root, entrypoint: 'codex' })
    }).home();

    expect(home.status).toBe('partial');
    expect(home.coverage.complete).toBe(false);
    expect(home.records).toHaveLength(1);
    expect(home.records?.[0].execution.status).toBe('unknown');
  });

  const integrityFailures = [
    'event_sequence_gap',
    'event_fingerprint_shape',
    'input_digest_shape',
    'event_filename_binding',
    'final_event_count',
    'final_event_set_digest',
    'owner_audit_complete'
  ] as const;

  it.each(integrityFailures)('keeps Host v2 incomplete when %s is tampered', async (failure) => {
    const root = await makeRoot();
    const sessionRef = 'x'.repeat(64);
    const artifacts = hostV2Artifacts(sessionRef, `host-v2-integrity-${failure}`);
    let event = { ...artifacts.event };
    let final = { ...artifacts.final };
    let eventFile: string | undefined;
    if (failure === 'event_sequence_gap') {
      event = { ...event, event_sequence: 1 };
      final = {
        ...final,
        event_set_digest: digest(canonicalJson([{ event_sequence: 1, event_fingerprint: event.event_fingerprint }]))
      };
    } else if (failure === 'event_fingerprint_shape') {
      event = { ...event, event_fingerprint: 'not-a-sha256' };
    } else if (failure === 'input_digest_shape') {
      event = { ...event, input_digest: 'not-a-sha256' };
    } else if (failure === 'event_filename_binding') {
      eventFile = '0'.repeat(64);
    } else if (failure === 'final_event_count') {
      final = { ...final, event_count: 2 };
    } else if (failure === 'final_event_set_digest') {
      final = { ...final, event_set_digest: 'f'.repeat(64) };
    } else if (failure === 'owner_audit_complete') {
      final = { ...final, owner_audit_complete: false };
    }
    await saveHostV2Artifacts(root, sessionRef, artifacts, { event, final, eventFile });

    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root, entrypoint: 'codex' })
    }).home();

    expect(home.status).toBe('partial');
    expect(home.coverage.complete).toBe(false);
    expect(home.records).toHaveLength(1);
    expect(home.records?.[0].execution.status).toBe('unknown');
  });

  it.each([
    ['present', 'Legacy display line'],
    ['omitted', undefined]
  ] as const)('keeps the legacy display_line requirement when it is %s', async (_label, displayLine) => {
    const root = await makeRoot();
    const sessionRef = 'y'.repeat(64);
    const turnId = `legacy-display-${_label}`;
    const key = digest(turnId);
    await save(root, sessionRef, `${key}.json`, adoption(sessionRef, turnId, `legacy-resolution-${_label}`));
    const events = join(root, sessionRef, `${key}.events`);
    await mkdir(events, { recursive: true });
    const event = legacyEvent(sessionRef, turnId, displayLine);
    await writeFile(join(events, 'legacy-event.json'), `${JSON.stringify(event)}\n`);

    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root, entrypoint: 'codex' })
    }).home();

    expect(home.records).toHaveLength(1);
    expect(home.status).toBe(displayLine === undefined ? 'partial' : 'available');
    expect(home.coverage.complete).toBe(displayLine !== undefined);
  });

  it('rejects a symlink root and reports a capped scan as partial', async () => {
    const root = await makeRoot();
    const linkedTarget = await makeRoot();
    const linkedRoot = join(root, 'linked-journal');
    await symlink(linkedTarget, linkedRoot);
    const unavailable = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root: linkedRoot })
    }).home();
    expect(unavailable).toMatchObject({ status: 'unavailable', records: null, coverage: { reason: 'journal_symlink_rejected' } });

    const cappedRoot = await makeRoot();
    const sessionRef = '2'.repeat(64);
    for (const turn of ['turn-a', 'turn-b']) {
      await save(cappedRoot, sessionRef, `${turn}.final.json`, finalArtifact(sessionRef, turn));
    }
    const capped = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root: cappedRoot, max_files: 1 })
    }).home();
    expect(capped.status).toBe('partial');
    expect(capped.coverage).toMatchObject({ complete: false, reason: 'journal_scan_capped', total: null });
  });

  it('keeps partial detail coverage in HTTP and refuses feedback when the record cannot be confirmed', async () => {
    const root = await makeRoot();
    const sessionRef = 'j'.repeat(64);
    await save(root, sessionRef, `${'9'.repeat(64)}.json`, adoption(sessionRef, 'turn-partial', 'resolution-partial', {
      receipt: { project_code: 'project-partial' }
    }));
    await save(root, sessionRef, `${'a'.repeat(64)}.json`, { malformed: true });
    const reader = createJudgmentHistoryReader({ source: createLocalJudgmentHistorySource({ root }) });
    const writer = createLocalJudgmentHistoryFeedbackWriter({ root, reader });
    const server = createServer((request, response) => {
      void createJudgmentHistoryHttpHandler({
        reader,
        writeFeedback: writer,
        assertWriteAllowed: () => undefined
      })(request, response);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const detail = await fetch(`${base}/api/judgment-history/records/unknown-partial`);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ status: 'partial', record: null, coverage: { total: null } });
    const feedback = await fetch(`${base}/api/judgment-history/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        record_id: 'unknown-partial',
        event_id: 'event-partial',
        kind: 'feedback',
        content: { summary: 'partial source' }
      })
    });
    expect(feedback.status).toBe(503);
    expect((await feedback.json()).error.code).toBe('judgment_history_partial');
  });

  it('appends normal feedback beside the journal, reads it back canonically, and is idempotent by event id', async () => {
    const root = await makeRoot();
    const sessionRef = '3'.repeat(64);
    const recordId = 'normal-feedback-1';
    const finalPath = join(root, sessionRef, 'turn-feedback.final.json');
    await save(root, sessionRef, 'turn-feedback.final.json', finalArtifact(sessionRef, 'turn-feedback', {
      record_id: recordId,
      project_code: 'project-feedback',
      public_judgment: { status: 'resolved', summary: 'Recorded selection', reason: 'Scope' }
    }));
    const reader = createJudgmentHistoryReader({ source: createLocalJudgmentHistorySource({ root }) });
    const writer = createLocalJudgmentHistoryFeedbackWriter({
      root,
      reader,
      now: () => new Date('2026-10-07T03:00:00.000Z')
    });
    const input = {
      record_id: recordId,
      event_id: 'event-feedback-1',
      kind: 'result' as const,
      content: { summary: '利用者の返信を確認した', outcome_status: 'confirmed' as const }
    };
    const before = await readFile(finalPath, 'utf8');
    const first = await writer(input);
    expect(first).toMatchObject({ created: true, status: 'saved', event: input });
    const detail = await reader.detail(recordId);
    expect(detail.record?.feedback_events).toEqual([input]);
    expect(await readFile(finalPath, 'utf8')).toBe(before);

    const repeated = await writer({ ...input });
    expect(repeated).toMatchObject({ created: false, status: 'already_saved', event: input });
    await expect(writer({ ...input, content: { summary: '別の結果' } })).rejects.toMatchObject({
      statusCode: 409,
      code: 'feedback_conflict'
    });
    await expect(writer({ ...input, owner_id: 'other-owner' })).rejects.toMatchObject({
      statusCode: 400,
      code: 'invalid_feedback'
    });
  });

  it('serves feedback POST through the common HTTP route and returns the canonical detail on readback', async () => {
    const root = await makeRoot();
    const sessionRef = '4'.repeat(64);
    const recordId = 'normal-feedback-http-1';
    await save(root, sessionRef, 'turn-http.final.json', finalArtifact(sessionRef, 'turn-http', { record_id: recordId }));
    const reader = createJudgmentHistoryReader({ source: createLocalJudgmentHistorySource({ root }) });
    const writer = createLocalJudgmentHistoryFeedbackWriter({ root, reader });
    const server = createServer((request, response) => {
      void createJudgmentHistoryHttpHandler({
        reader,
        writeFeedback: writer,
        assertWriteAllowed: () => undefined
      })(request, response);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const input = {
      record_id: recordId,
      event_id: 'event-http-1',
      kind: 'feedback',
      content: { summary: '画面で保存済みを確認した' }
    };
    const created = await fetch(`${base}/api/judgment-history/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ status: 'saved', saved: true, feedback_event: input });
    const detail = await fetch(`${base}/api/judgment-history/records/${recordId}`);
    expect(detail.status).toBe(200);
    expect((await detail.json()).record.feedback_events).toEqual([input]);
    const repeated = await fetch(`${base}/api/judgment-history/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    });
    expect(repeated.status).toBe(200);
    const conflict = await fetch(`${base}/api/judgment-history/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, content: { summary: '別内容' } })
    });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe('feedback_conflict');
  });

  it('reports an empty journal as zero records without a next page', async () => {
    const root = await makeRoot();
    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root, entrypoint: 'codex' })
    }).home();
    expect(home.status).toBe('available');
    expect(home.records).toEqual([]);
    expect(home.coverage).toMatchObject({ complete: true, total: 0, reason: null });
    expect(home.pagination).toMatchObject({ has_more: false, next_cursor: null, limit: 50 });
  });

  it('ends the newest-first page when the filtered records fill it exactly', async () => {
    const root = await makeRoot();
    const sessionRef = 'p'.repeat(64);
    await save(root, sessionRef, `${'1'.repeat(64)}.json`, adoption(sessionRef, 'turn-older', 'resolution-older', {
      receipt: { resolved_at: '2026-10-01T00:00:00.000Z' }
    }));
    await save(root, sessionRef, `${'2'.repeat(64)}.json`, adoption(sessionRef, 'turn-newer', 'resolution-newer', {
      receipt: { resolved_at: '2026-10-14T00:00:00.000Z' }
    }));
    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root, entrypoint: 'codex' })
    }).home({ limit: 2 });
    expect(home.records?.map((record) => record.record_id)).toEqual(['resolution-newer', 'resolution-older']);
    expect(home.pagination).toMatchObject({ has_more: false, next_cursor: null, limit: 2 });
    expect(home.coverage.total).toBe(2);
  });

  it('keeps the newest artifact when the scan cap stops after one file', async () => {
    const root = await makeRoot();
    const sessionRef = 'q'.repeat(64);
    const olderName = `${'a'.repeat(64)}.json`;
    const newerName = `${'b'.repeat(64)}.json`;
    await save(root, sessionRef, olderName, adoption(sessionRef, 'turn-old', 'resolution-old', {
      receipt: { resolved_at: '2026-01-01T00:00:00.000Z' }
    }));
    await save(root, sessionRef, newerName, adoption(sessionRef, 'turn-new', 'resolution-new', {
      receipt: { resolved_at: '2026-10-14T00:00:00.000Z' }
    }));
    await utimes(join(root, sessionRef, olderName), new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
    await utimes(join(root, sessionRef, newerName), new Date('2026-10-14T00:00:00Z'), new Date('2026-10-14T00:00:00Z'));
    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root, entrypoint: 'codex', max_files: 1 })
    }).home({ limit: 1 });
    expect(home.status).toBe('partial');
    expect(home.coverage.reason).toBe('journal_scan_capped');
    expect(home.records?.map((record) => record.record_id)).toEqual(['resolution-new']);
    expect(home.pagination.has_more).toBe(false);
  });

  it('looks up many resolution ids with one journal read', async () => {
    const root = await makeRoot();
    const sessionRef = 'r'.repeat(64);
    await save(root, sessionRef, `${'c'.repeat(64)}.json`, adoption(sessionRef, 'turn-a', 'resolution-a'));
    await save(root, sessionRef, `${'d'.repeat(64)}.json`, adoption(sessionRef, 'turn-b', 'resolution-b'));
    const inner = createLocalJudgmentHistorySource({ root, entrypoint: 'codex' });
    let reads = 0;
    const reader = createJudgmentHistoryReader({
      source: {
        storage: 'local',
        timings: () => inner.timings?.() ?? null,
        async read() {
          reads += 1;
          return inner.read();
        }
      }
    });
    const batch = await reader.findByResolutionIds(['resolution-b', 'resolution-a', 'missing-resolution']);
    expect(reads).toBe(1);
    expect(batch.records.map((record) => record?.record_id ?? null)).toEqual(['resolution-b', 'resolution-a', null]);
  });

  it('returns null for an out-of-scope resolution id and a missing id alike', async () => {
    const root = await makeRoot();
    const sessionRef = 's'.repeat(64);
    await save(root, sessionRef, `${'e'.repeat(64)}.json`, adoption(sessionRef, 'turn-in', 'resolution-in', {
      receipt: { project_code: 'project-in' }
    }));
    await save(root, sessionRef, `${'f'.repeat(64)}.json`, adoption(sessionRef, 'turn-out', 'resolution-out', {
      receipt: { project_code: 'project-out' }
    }));
    const reader = createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root, entrypoint: 'codex' }),
      authorizeProject: (project) => project === 'project-in'
    });
    const batch = await reader.findByResolutionIds(['resolution-in', 'resolution-out', 'resolution-missing']);
    expect(batch.status).toBe('available');
    expect(batch.records.map((record) => record?.record_id ?? null)).toEqual(['resolution-in', null, null]);
    expect(JSON.stringify(batch)).not.toContain('resolution-out');
    expect(JSON.stringify(batch)).not.toContain('project-out');
    await expect(reader.detail('resolution-out')).rejects.toMatchObject({ statusCode: 403, code: 'project_scope_forbidden' });
  });

  it('sends Server-Timing for a newest-first home read', async () => {
    const root = await makeRoot();
    const reader = createJudgmentHistoryReader({ source: createLocalJudgmentHistorySource({ root }) });
    const server = createServer((request, response) => {
      void createJudgmentHistoryHttpHandler({ reader })(request, response);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const response = await fetch(`${base}/api/judgment-history/home`);
    expect(response.status).toBe(200);
    const timing = response.headers.get('server-timing') ?? '';
    expect(timing).toMatch(/journal;dur=\d/);
    expect(timing).toMatch(/page;dur=\d/);
    expect(timing).toContain('order;desc="newest-first"');
  });

  it('keeps Server-Timing on the request that measured it', async () => {
    let releaseSlow: () => void = () => {};
    const slowGate = new Promise<void>((resolve) => { releaseSlow = resolve; });
    let reads = 0;
    let sharedJournal = 0;
    const coverage = {
      complete: true,
      storage: 'local' as const,
      reason: null,
      sources: [{ entrypoint: 'unknown' as const, status: 'available' as const, reason: null }],
      total: 0
    };
    const source = {
      storage: 'local' as const,
      timings: () => ({
        total_ms: sharedJournal,
        journal_ms: sharedJournal,
        page_ms: 0,
        cache_hits: sharedJournal,
        cache_misses: 0,
        parallel_limit: sharedJournal,
        scanned_files: sharedJournal
      }),
      async read() {
        const mine = ++reads;
        const slow = mine === 1;
        if (slow) await slowGate;
        const journal = slow ? 40 : 5;
        sharedJournal = journal;
        if (!slow) {
          releaseSlow();
          await Promise.resolve();
        }
        return {
          status: 'available' as const,
          records: [],
          coverage,
          timings: {
            total_ms: journal,
            journal_ms: journal,
            page_ms: 0,
            cache_hits: journal,
            cache_misses: 0,
            parallel_limit: journal,
            scanned_files: journal
          }
        };
      }
    };
    const reader = createJudgmentHistoryReader({ source });
    const server = createServer((request, response) => {
      void createJudgmentHistoryHttpHandler({ reader })(request, response);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const slowResponse = fetch(`${base}/api/judgment-history/home`);
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 1000;
      const tick = (): void => {
        if (reads >= 1) resolve();
        else if (Date.now() > deadline) reject(new Error('the slow read did not start'));
        else setTimeout(tick, 5);
      };
      tick();
    });
    const fastResponse = fetch(`${base}/api/judgment-history/home`);
    const [slow, fast] = await Promise.all([slowResponse, fastResponse]);
    expect(slow.status).toBe(200);
    expect(fast.status).toBe(200);
    expect(slow.headers.get('server-timing')).toContain('journal;dur=40.0');
    expect(slow.headers.get('server-timing')).toContain('cache;desc="hits=40,misses=0"');
    expect(slow.headers.get('server-timing')).toContain('parallel;desc="40"');
    expect(fast.headers.get('server-timing')).toContain('journal;dur=5.0');
    expect(fast.headers.get('server-timing')).toContain('cache;desc="hits=5,misses=0"');
    expect(fast.headers.get('server-timing')).toContain('parallel;desc="5"');
  });

  it('never runs more journal reads than the parallel limit', async () => {
    let active = 0;
    let maxActive = 0;
    await mapWithConcurrencyLimit(Array.from({ length: 8 }, (_, index) => index), 2, async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
    });
    expect(maxActive).toBe(2);
    const root = await makeRoot();
    const source = createLocalJudgmentHistorySource({ root, read_parallel: 2 });
    await createJudgmentHistoryReader({ source }).home();
    expect(source.timings?.()?.parallel_limit).toBe(2);
  });
});

describe('judgment frame basis (story-judgment-history-frame-basis-v1)', () => {
  async function saveHostV2WithEvents(
    root: string,
    sessionRef: string,
    turnId: string,
    extraEvents: ReadonlyArray<Record<string, unknown>>
  ): Promise<void> {
    const artifacts = hostV2Artifacts(sessionRef, turnId);
    const events = [artifacts.event, ...extraEvents].map((event, index) => ({
      ...event,
      event_sequence: index,
      tool_use_id: `${turnId}-tool-${index}`,
      event_fingerprint: digest(`${turnId}-fingerprint-${index}`),
      input_digest: digest(`${turnId}-input-${index}`)
    }));
    const final = {
      ...artifacts.final,
      event_count: events.length,
      qualifying_event_count: events.length,
      event_set_digest: digest(canonicalJson(events.map((event) => ({
        event_sequence: event.event_sequence,
        event_fingerprint: event.event_fingerprint
      }))))
    };
    await saveHostV2Artifacts(root, sessionRef, artifacts, { event: events[0], final });
    const directory = join(root, sessionRef, `${artifacts.key}.events`);
    for (const event of events.slice(1)) {
      await writeFile(join(directory, `${digest(String(event.tool_use_id))}.json`), `${JSON.stringify(event)}\n`);
    }
  }

  const frameEvent = {
    schema_version: 'brainbase-judgment-tool-event-v1',
    recorded_at: '2026-10-07T01:40:00.000Z',
    tool_name: 'mcp__brainbase__brainbase_judgment_frame_record',
    event_kind: 'frame',
    success: true,
    satisfies: ['judgment.frame'],
    response_digest: digest('frame-response'),
    safe_metadata: {
      judgment_frame: {
        selected_references: [
          { ref: 'phi_visible_or_not_value', kind: 'philosophy', why: '画面で見えることが価値の条件' },
          { ref: 'fnd_objective_phi_remove_human_bottleneck_v1_c1', kind: 'objective', why: '定型判断を任せる' },
          { ref: 'fnd_model_sato_world_model_20260928_wm_034_v1', kind: 'model', why: '記録の無い判断の扱い' }
        ],
        alternatives: [
          {
            label: '画面で根拠を見せる',
            uses: [
              { ref: 'phi_visible_or_not_value', role: 'constraint', note: 'n', verdict: 'satisfied' },
              { ref: 'fnd_objective_phi_remove_human_bottleneck_v1_c1', role: 'criterion', note: 'n' },
              { ref: 'fnd_model_sato_world_model_20260928_wm_034_v1', role: 'prediction', note: 'n', check: { falsified_if: 'x', status: 'held', evidence: 'e' } }
            ]
          },
          {
            label: '何もしない',
            uses: [
              { ref: 'phi_visible_or_not_value', role: 'constraint', note: 'n', verdict: 'violated' },
              { ref: 'fnd_objective_phi_remove_human_bottleneck_v1_c1', role: 'criterion', note: 'n' },
              { ref: 'fnd_model_sato_world_model_20260928_wm_034_v1', role: 'prediction', note: 'n' }
            ]
          }
        ],
        chosen_option: '画面で根拠を見せる'
      }
    }
  };

  function personalAnswerEvent(status: string, referenceIds: string[]): Record<string, unknown> {
    return {
      schema_version: 'brainbase-judgment-tool-event-v1',
      recorded_at: '2026-10-07T01:35:00.000Z',
      tool_name: 'mcp__brainbase__brainbase_personal_kg_answer_record',
      event_kind: 'personal_answer',
      success: true,
      satisfies: [],
      response_digest: digest(`answer-${status}`),
      safe_metadata: {
        personal_answer: {
          schema_version: 'brainbase-personal-kg-answer-v1',
          question_digest: `sha256:${digest('q')}`,
          status,
          reference_ids: referenceIds,
          answer: '本人だけが読める回答',
          reason: 'r'
        }
      }
    };
  }

  it('carries the chosen option usage and the applied Personal KG records without their content', async () => {
    const root = await makeRoot();
    const sessionRef = 'f'.repeat(64);
    await saveHostV2WithEvents(root, sessionRef, 'frame-basis-applied', [
      personalAnswerEvent('resolved', ['adopt_sato_world_model_20260928_wm_055_v1', 'adopt_sato_world_model_20260928_wm_055_v1']),
      frameEvent
    ]);

    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root, entrypoint: 'codex' })
    }).home();

    expect(home.status).toBe('available');
    const references = home.records?.[0].judgment.selected_references ?? [];
    expect(references.map(({ ref, kind, usage }) => ({ ref, kind, usage }))).toEqual([
      { ref: 'phi_visible_or_not_value', kind: 'philosophy', usage: 'constraint:satisfied' },
      { ref: 'fnd_objective_phi_remove_human_bottleneck_v1_c1', kind: 'objective', usage: 'criterion' },
      { ref: 'fnd_model_sato_world_model_20260928_wm_034_v1', kind: 'model', usage: 'prediction:held' },
      { ref: 'adopt_sato_world_model_20260928_wm_055_v1', kind: 'personal_knowledge', usage: 'applied' }
    ]);
    expect(JSON.stringify(home.records?.[0])).not.toContain('本人だけが読める回答');
  });

  it('does not count an unresolved Personal KG answer as applied', async () => {
    const root = await makeRoot();
    const sessionRef = 'g'.repeat(64);
    await saveHostV2WithEvents(root, sessionRef, 'frame-basis-no-answer', [
      personalAnswerEvent('no_answer', ['adopt_sato_world_model_20260928_wm_001_v1']),
      frameEvent
    ]);

    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root, entrypoint: 'codex' })
    }).home();

    const kinds = (home.records?.[0].judgment.selected_references ?? []).map((reference) => reference.kind);
    expect(kinds).toEqual(['philosophy', 'objective', 'model']);
  });

  function historyReadEvent(read: Record<string, unknown> | null, success = true): Record<string, unknown> {
    return {
      schema_version: 'brainbase-judgment-tool-event-v1',
      recorded_at: '2026-12-11T01:35:00.000Z',
      tool_name: 'mcp__brainbase__brainbase_get_judgment_history_record',
      event_kind: 'judgment_history_read',
      success,
      satisfies: [],
      response_digest: digest(`history-read-${JSON.stringify(read)}-${success}`),
      safe_metadata: read === null ? {} : { judgment_history_read: read }
    };
  }

  it('records a found past judgment read once as consulted, never as applied', async () => {
    const root = await makeRoot();
    const sessionRef = 'h'.repeat(64);
    const pastA = 'a'.repeat(64);
    const pastB = 'b'.repeat(64);
    await saveHostV2WithEvents(root, sessionRef, 'history-read-found', [
      historyReadEvent({ status: 'found', record_id: pastA, summary: '過去の判断の本文' }),
      historyReadEvent({ status: 'found', record_id: pastA }),
      historyReadEvent({ status: 'found', record_id: pastB }),
      frameEvent
    ]);

    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root, entrypoint: 'codex' })
    }).home();

    expect(home.status).toBe('available');
    const references = home.records?.[0].judgment.selected_references ?? [];
    const history = references.filter((reference) => reference.kind === 'judgment_history');
    expect(history).toEqual([
      { ref: pastA, kind: 'judgment_history', version: null, digest: null, why: null, usage: 'consulted', availability: 'unknown' },
      { ref: pastB, kind: 'judgment_history', version: null, digest: null, why: null, usage: 'consulted', availability: 'unknown' }
    ]);
    expect(references.some((reference) => reference.usage === 'applied')).toBe(false);
    expect(references.filter((reference) => reference.kind !== 'judgment_history').map(({ kind }) => kind))
      .toEqual(['philosophy', 'objective', 'model']);
    expect(JSON.stringify(home.records?.[0])).not.toContain('過去の判断の本文');
  });

  it('skips failed, empty, list-only and malformed past judgment reads', async () => {
    const root = await makeRoot();
    const sessionRef = 'i'.repeat(64);
    await saveHostV2WithEvents(root, sessionRef, 'history-read-skipped', [
      historyReadEvent({ status: 'found', record_id: 'c'.repeat(64) }, false),
      historyReadEvent({ status: 'not_found', record_id: 'd'.repeat(64) }),
      historyReadEvent({ status: 'listed' }),
      historyReadEvent({ status: 'found' }),
      historyReadEvent({ status: 'found', record_id: 'not-a-record-id' }),
      historyReadEvent(null),
      frameEvent
    ]);

    const home = await createJudgmentHistoryReader({
      source: createLocalJudgmentHistorySource({ root, entrypoint: 'codex' })
    }).home();

    const kinds = (home.records?.[0].judgment.selected_references ?? []).map((reference) => reference.kind);
    expect(kinds).toEqual(['philosophy', 'objective', 'model']);
  });
});
