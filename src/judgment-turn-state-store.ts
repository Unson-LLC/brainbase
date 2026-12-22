import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, readdirSync,
  renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { canonicalJson } from './judgment-resolution-contract.js';

type Json = Record<string, unknown>;
type Saved = { status: 'saved' | 'already_saved' };
type Aux = Partial<Record<'continuation' | 'autonomy' | 'recovery' | 'repair' | 'diagnostics' | 'execution_outcome', unknown>>;
export type JudgmentTurnStart = {
  resolution_id: string;
  entrypoint: string;
  episode: Json;
  turn_input?: Json | null;
};
export type JudgmentTurnFinal = { final: Json; value_proof?: Json | null; recorded_at?: string };
export type JudgmentTurnEvent = {
  event_fingerprint: string;
  tool_use_id: string;
  event_sequence: number;
  event: Json;
};
export type JudgmentTurnState = {
  session_ref: string;
  turn_hash: string;
  expires_at?: string;
  finalized?: { record_id: string; resolution_id: string; content_digest: string } | null;
  turn_ref: string;
  project_code: string;
  state: 'open' | 'finalized' | 'aborted';
  version: number;
  turn_id: string;
  episode: Json | null;
  turn_input: Json | null;
  resolution_id: string | null;
  entrypoint: string | null;
  aux_state: Aux;
  event_count: number;
  scope_binding: Json;
};
type Approval = { approval_turn_hash: string; approval_entry: Json };
type ApprovalList = {
  approvals: (Approval & { project_code: string; created_at: string })[];
  coverage: { complete: boolean; reason: string | null };
};
type FinalAck = Saved & { record_id?: string; resolution_id?: string; content_digest?: string };
type EventInput = Omit<JudgmentTurnEvent, 'event_sequence'> & { event_sequence?: number };
type Caller = { trustedToken?: string; trustedAuthKind?: string; trustedPrincipal?: { personId: string; projectCodes: string[] } };

/** One project per store. API stores are request-scoped and never cache a turn. */
export interface JudgmentTurnStateStore {
  readonly mode: 'fs' | 'api';
  readonly projectCode: string;
  assertCaller(caller: Caller): void;
  bindScope(ref: string, turnId: string): Promise<Saved>;
  start(ref: string, input: JudgmentTurnStart): Promise<Saved>;
  read(ref: string): Promise<JudgmentTurnState>;
  readTurnInput(ref: string): Promise<Json>;
  readEvents(ref: string): Promise<JudgmentTurnEvent[]>;
  appendEvent(ref: string, input: EventInput): Promise<Saved & { event_sequence: number }>;
  updateAux(ref: string, patch: Aux, expectedVersion?: number): Promise<JudgmentTurnState>;
  finalize(ref: string, input: JudgmentTurnFinal): Promise<FinalAck>;
  recordApproval(sessionRef: string, input: Approval): Promise<Saved>;
  listApprovals(sessionRef: string): Promise<ApprovalList>;
}

export class JudgmentTurnStateError extends Error {
  constructor(readonly status: number, readonly code: string, readonly details?: Json) {
    super(code);
  }
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const judgmentTurnRef = (sessionId: string, turnId: string) => hash(sessionId) + '/' + hash(turnId);
const hex = /^[a-f0-9]{64}$/u;
const object = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
function checkRef(ref: string, session = false) {
  if (typeof ref !== 'string' || !(session ? hex : /^[a-f0-9]{64}\/[a-f0-9]{64}$/u).test(ref)) {
    throw new JudgmentTurnStateError(400, 'judgment_turn_state_input_invalid');
  }
}

export interface HttpJudgmentTurnStateOptions extends Caller {
  apiBaseUrl: string;
  projectCode: string;
  fetch?: typeof globalThis.fetch;
  hookTimeoutMs?: number;
  finalizeTimeoutMs?: number;
}

function verify(value: unknown): asserts value {
  if (!value) throw new JudgmentTurnStateError(503, 'judgment_turn_state_response_invalid');
}

export class HttpJudgmentTurnStateStore implements JudgmentTurnStateStore {
  readonly mode = 'api';
  readonly projectCode: string;
  readonly #options: HttpJudgmentTurnStateOptions;
  readonly #base: URL;

  constructor(options: HttpJudgmentTurnStateOptions) {
    this.#base = new URL('/api/organization/judgment-journal/turn-states/', options.apiBaseUrl);
    if (this.#base.protocol !== 'https:' && !(this.#base.protocol === 'http:'
      && ['localhost', '127.0.0.1', '[::1]'].includes(this.#base.hostname))) throw new TypeError('Invalid API URL');
    this.projectCode = options.projectCode;
    if (!this.projectCode?.trim()) throw new TypeError('Project code required');
    for (const ms of [options.hookTimeoutMs, options.finalizeTimeoutMs]) {
      if (ms !== undefined && (!Number.isSafeInteger(ms) || ms < 1 || ms > 2147483647)) throw new TypeError('Invalid timeout');
    }
    this.#options = { ...options };
  }

  assertCaller(caller: Caller) {
    if (caller.trustedAuthKind !== 'brainbase-jwt' || !caller.trustedToken?.trim()
      || !caller.trustedPrincipal?.personId?.startsWith('per_')
      || this.#options.trustedAuthKind !== caller.trustedAuthKind
      || this.#options.trustedToken !== caller.trustedToken
      || this.#options.trustedPrincipal?.personId !== caller.trustedPrincipal.personId) {
      throw new JudgmentTurnStateError(503, 'judgment_turn_state_person_auth_required');
    }
    if (!caller.trustedPrincipal.projectCodes.includes(this.projectCode)) {
      throw new JudgmentTurnStateError(403, 'judgment_journal_forbidden');
    }
  }

  async #request(ref: string, suffix: string, method = 'GET', body?: Json) {
    const options = this.#options;
    this.assertCaller(options);
    const session = suffix === '/approvals';
    checkRef(ref, session);
    const url = new URL(ref + suffix, this.#base);
    if (!body) url.searchParams.set('project_code', this.projectCode);
    const signal = AbortSignal.timeout(suffix === '/finalize' ? options.finalizeTimeoutMs ?? 3000 : options.hookTimeoutMs ?? 1500);
    let response: Response;
    let data: unknown;
    try {
      response = await (options.fetch ?? globalThis.fetch)(url, {
        method, redirect: 'error', signal,
        headers: { Authorization: 'Bearer ' + options.trustedToken, 'Content-Type': 'application/json' },
        body: body && JSON.stringify({ ...body, project_code: this.projectCode }),
      });
      data = await response.json();
    } catch {
      throw new JudgmentTurnStateError(503, signal.aborted ? 'judgment_turn_state_timeout' : 'judgment_turn_state_unavailable');
    }
    if (!response.ok) {
      const error = object(data) && object(data.error) ? data.error : {};
      const code = typeof error.code === 'string' && /^judgment_[a-z0-9_]{1,80}$/.test(error.code)
        ? error.code : 'judgment_turn_state_unavailable';
      throw new JudgmentTurnStateError(response.status, code, object(error.details) ? error.details : undefined);
    }
    verify(object(data));
    const eventWrite = suffix === '/events' && method === 'POST';
    if (!eventWrite && !(session && body)) verify(data.contract_version === 'brainbase.judgment-turn-state.v1');
    if (session) verify(data.session_ref === ref);
    else if (['/scope', '/start', '/aux', ''].includes(suffix)) {
      verify(object(data.turn_state) && data.turn_state.turn_ref === ref && data.turn_state.project_code === this.projectCode
        && data.turn_state.session_ref === ref.split('/')[0] && data.turn_state.turn_hash === ref.split('/')[1]
        && typeof data.turn_state.turn_id === 'string' && hash(data.turn_state.turn_id) === data.turn_state.turn_hash
        && object(data.turn_state.scope_binding) && object(data.turn_state.aux_state) && Number.isSafeInteger(data.turn_state.version)
        && (data.turn_state.episode === null || object(data.turn_state.episode))
        && (data.turn_state.turn_input === null || object(data.turn_state.turn_input))
        && ['open', 'finalized', 'aborted'].includes(String(data.turn_state.state)));
    } else verify(data.turn_ref === ref);
    if (method === 'GET') verify(response.status === 200 && (data.status === 'available' || (session && data.status === 'partial')));
    else if (method === 'PATCH') verify(response.status === 200 && data.status === 'saved');
    else verify((response.status === 201 && data.status === 'saved') || (response.status === 200 && data.status === 'already_saved'));
    return data;
  }

  async bindScope(ref: string, turnId: string) {
    return await this.#request(ref, '/scope', 'PUT', { turn_id: turnId }) as Saved;
  }
  async start(ref: string, input: JudgmentTurnStart) {
    return await this.#request(ref, '/start', 'POST', input) as Saved;
  }
  async read(ref: string) {
    return (await this.#request(ref, '')).turn_state as JudgmentTurnState;
  }
  async readTurnInput(ref: string) {
    const { turn_input } = await this.#request(ref, '/turn-input');
    verify(object(turn_input) && (turn_input.project_code === undefined || turn_input.project_code === this.projectCode)
      && typeof turn_input.turn_id === 'string' && hash(turn_input.turn_id) === ref.split('/')[1]);
    return turn_input;
  }
  async readEvents(ref: string) {
    const { events } = await this.#request(ref, '/events');
    verify(Array.isArray(events) && events.every((row, i) => object(row) && row.event_sequence === i
      && object(row.event) && typeof row.event_fingerprint === 'string' && hex.test(row.event_fingerprint)
      && typeof row.tool_use_id === 'string'));
    return events as JudgmentTurnEvent[];
  }
  async appendEvent(ref: string, input: EventInput) {
    const result = await this.#request(ref, '/events', 'POST', input);
    verify(Number.isSafeInteger(result.event_sequence) && (input.event_sequence === undefined || input.event_sequence === result.event_sequence));
    return result as Saved & { event_sequence: number };
  }
  async updateAux(ref: string, patch: Aux, expectedVersion?: number) {
    const result = await this.#request(ref, '/aux', 'PATCH', { aux_state: patch, expected_version: expectedVersion });
    return result.turn_state as JudgmentTurnState;
  }
  async finalize(ref: string, input: JudgmentTurnFinal) {
    const { final, value_proof, recorded_at } = input;
    const result = await this.#request(ref, '/finalize', 'POST', { final, value_proof, recorded_at });
    verify(typeof result.record_id === 'string' && hex.test(result.record_id)
      && typeof result.resolution_id === 'string' && result.resolution_id.trim()
      && typeof result.content_digest === 'string' && /^sha256:[a-f0-9]{64}$/u.test(result.content_digest));
    return result as Required<FinalAck> & { turn_ref: string };
  }
  async recordApproval(sessionRef: string, input: Approval) {
    const result = await this.#request(sessionRef, '/approvals', 'POST', input);
    verify(result.approval_turn_hash === input.approval_turn_hash);
    return result as Saved;
  }
  async listApprovals(sessionRef: string) {
    const result = await this.#request(sessionRef, '/approvals');
    verify(Array.isArray(result.approvals) && object(result.coverage) && result.coverage.complete === (result.status === 'available')
      && result.approvals.every(row => object(row) && row.project_code === this.projectCode && object(row.approval_entry)));
    return result as ApprovalList;
  }
}

// Keep the same exclusive lock and atomic publication rules as judgment-host.
function writeJournalJson(path: string, value: Json, publish: typeof linkSync): void {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temp = join(directory, `.${basename(path)}.${randomUUID()}.tmp`);
  const descriptor = openSync(temp, 'wx', 0o600);
  try {
    try {
      writeFileSync(descriptor, `${JSON.stringify(value)}\n`);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    publish(temp, path);
  } finally {
    try { unlinkSync(temp); } catch { /* A successful rename already removed the temporary path. */ }
  }
}

const writeImmutableJsonFile = (path: string, value: Json) => writeJournalJson(path, value, linkSync);
const replaceJsonFile = (path: string, value: Json) => writeJournalJson(path, value, renameSync);

async function withJournalLock<T>(lockPath: string, operation: () => T | Promise<T>): Promise<T> {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  let descriptor: number | null = null;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      descriptor = openSync(lockPath, 'wx', 0o600);
      break;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    }
  }
  if (descriptor === null) throw new Error('judgment_episode_lock_timeout');
  let operationError: unknown;
  try {
    writeFileSync(descriptor, `${process.pid}\n`);
    return await operation();
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    let releaseError: unknown;
    try { closeSync(descriptor); } catch (error) { releaseError = error; }
    try { unlinkSync(lockPath); } catch (error) {
      releaseError ??= error;
    }
    if (releaseError && operationError === undefined) {
      throw new Error('judgment_episode_lock_release_failed', { cause: releaseError });
    }
  }
}

function readObject(path: string): Json | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!object(value)) throw new Error('judgment_record_corrupt');
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function saveOnce(path: string, value: Json, conflict: string): Saved {
  const current = readObject(path);
  if (current === null) {
    writeImmutableJsonFile(path, value);
    return { status: 'saved' };
  }
  if (canonicalJson(current) !== canonicalJson(value)) throw new JudgmentTurnStateError(409, conflict);
  return { status: 'already_saved' };
}

/** Local single-owner journal. Existing hosts can keep using their native file operations. */
export class FsJudgmentTurnStateStore implements JudgmentTurnStateStore {
  readonly mode = 'fs';
  readonly projectCode: string;
  readonly #root: string;

  constructor(options: { journalRoot: string; projectCode: string }) {
    if (!options.journalRoot || !options.projectCode) throw new TypeError('Journal root and project required');
    this.#root = options.journalRoot;
    this.projectCode = options.projectCode;
  }
  assertCaller() { /* Local owner. */ }

  #prefix(ref: string) {
    checkRef(ref);
    return join(this.#root, ref);
  }

  async bindScope(ref: string, turnId: string) {
    const path = this.#prefix(ref);
    if (hash(turnId) !== ref.split('/')[1]) throw new JudgmentTurnStateError(400, 'judgment_turn_state_input_invalid');
    return withJournalLock(path + '.lock', () => saveOnce(path + '.scope.json',
      { turn_id: turnId, project_code: this.projectCode, turn_ref: ref }, 'judgment_history_scope_mismatch'));
  }

  #scope(ref: string) {
    const scope = readObject(this.#prefix(ref) + '.scope.json');
    if (scope && (scope.project_code !== this.projectCode || scope.turn_ref !== ref
      || typeof scope.turn_id !== 'string' || hash(scope.turn_id) !== ref.split('/')[1])) {
      throw new JudgmentTurnStateError(409, 'judgment_history_scope_mismatch');
    }
    return scope;
  }

  #open(ref: string) {
    const path = this.#prefix(ref);
    this.#scope(ref);
    if (readObject(path + '.final.json')) throw new JudgmentTurnStateError(409, 'judgment_turn_state_not_open');
    return path;
  }

  async start(ref: string, input: JudgmentTurnStart) {
    return withJournalLock(this.#prefix(ref) + '.lock', () => {
      const path = this.#open(ref);
      if (!this.#scope(ref)) throw new JudgmentTurnStateError(404, 'judgment_turn_state_not_found');
      const conflict = 'judgment_turn_state_start_conflict';
      saveOnce(path + '.start.json', { resolution_id: input.resolution_id, entrypoint: input.entrypoint,
        digest: hash(canonicalJson({ episode: input.episode, turn_input: input.turn_input ?? null })) }, conflict);
      if (input.turn_input) saveOnce(path + '.turn-input.json', input.turn_input, conflict);
      return saveOnce(path + '.episode.json', input.episode, conflict);
    });
  }

  async read(ref: string): Promise<JudgmentTurnState> {
    const path = this.#prefix(ref);
    const scope = this.#scope(ref);
    const episode = readObject(path + '.episode.json');
    if (!scope && !episode) throw new JudgmentTurnStateError(404, 'judgment_turn_state_not_found');
    const start = readObject(path + '.start.json');
    const aux = readObject(path + '.aux.json');
    const events = await this.readEvents(ref);
    const closed = !!readObject(path + '.final.json');
    return {
      session_ref: ref.split('/')[0], turn_hash: ref.split('/')[1],
      turn_ref: ref, project_code: this.projectCode, scope_binding: scope ?? {},
      turn_id: String(scope?.turn_id ?? episode?.turn_id ?? ''),
      state: closed ? 'finalized' : 'open', episode, turn_input: readObject(path + '.turn-input.json'),
      aux_state: (aux?.aux_state ?? {}) as Aux, event_count: events.length,
      version: 1 + Number(!!episode) + events.length + Number(aux?.revision ?? 0) + Number(closed),
      resolution_id: start ? String(start.resolution_id) : null, entrypoint: start ? String(start.entrypoint) : null,
    };
  }

  async readTurnInput(ref: string) {
    const input = readObject(this.#open(ref) + '.turn-input.json');
    if (!input) throw new JudgmentTurnStateError(404, 'judgment_turn_state_turn_input_missing');
    if (input.project_code !== undefined && input.project_code !== this.projectCode) {
      throw new JudgmentTurnStateError(409, 'judgment_history_scope_mismatch');
    }
    return input;
  }

  async readEvents(ref: string) {
    this.#scope(ref);
    const dir = this.#prefix(ref) + '.events';
    let names: string[];
    try { names = readdirSync(dir); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    return names.filter(name => name.endsWith('.json')).map(name => {
      const event = readObject(join(dir, name));
      if (!event || typeof event.tool_use_id !== 'string' || typeof event.event_fingerprint !== 'string'
        || !hex.test(event.event_fingerprint)) throw new Error('judgment_record_corrupt');
      return { event, event_sequence: Number(event.event_sequence ?? Number(event.sequence) - 1),
        tool_use_id: event.tool_use_id, event_fingerprint: event.event_fingerprint };
    }).sort((a, b) => a.event_sequence - b.event_sequence).map((row, index) => {
      if (row.event_sequence !== index) throw new Error('judgment_record_corrupt');
      return row;
    });
  }

  async appendEvent(ref: string, input: EventInput): Promise<Saved & { event_sequence: number }> {
    const path = this.#prefix(ref);
    return withJournalLock(path + '.lock', async () => {
      if (!this.#scope(ref) && !readObject(path + '.episode.json')) {
        throw new JudgmentTurnStateError(404, 'judgment_turn_state_not_found');
      }
      const events = await this.readEvents(ref);
      const prior = events.find(row => row.event_fingerprint === input.event_fingerprint);
      const index = prior?.event_sequence ?? events.length;
      if (input.event_sequence !== undefined && input.event_sequence !== index) {
        throw new JudgmentTurnStateError(409, 'judgment_turn_state_event_sequence_conflict', { next_sequence: events.length });
      }
      if (!hex.test(input.event_fingerprint) || !input.tool_use_id) throw new JudgmentTurnStateError(400, 'judgment_turn_state_input_invalid');
      const event = { ...input.event, tool_use_id: input.tool_use_id, event_fingerprint: input.event_fingerprint, event_sequence: index };
      if (prior) {
        if (canonicalJson(prior.event) !== canonicalJson(event)) throw new JudgmentTurnStateError(409, 'judgment_turn_state_event_conflict');
        return { status: 'already_saved', event_sequence: index };
      }
      this.#open(ref);
      writeImmutableJsonFile(join(path + '.events', String(index + 1).padStart(8, '0') + '-' + hash(input.tool_use_id) + '.json'), event);
      return { status: 'saved', event_sequence: index };
    });
  }

  async updateAux(ref: string, patch: Aux, expectedVersion?: number) {
    return withJournalLock(this.#prefix(ref) + '.lock', async () => {
      const file = this.#open(ref) + '.aux.json';
      const state = await this.read(ref);
      if (expectedVersion !== undefined && expectedVersion !== state.version) {
        throw new JudgmentTurnStateError(409, 'judgment_turn_state_version_conflict', { version: state.version });
      }
      const aux: Json = { ...state.aux_state, ...patch };
      for (const key of Object.keys(aux)) if (aux[key] === null) delete aux[key];
      replaceJsonFile(file, { aux_state: aux, revision: Number(readObject(file)?.revision ?? 0) + 1 });
      return this.read(ref);
    });
  }

  async finalize(ref: string, input: JudgmentTurnFinal) {
    const path = this.#prefix(ref);
    return withJournalLock(path + '.lock', async () => {
      const state = await this.read(ref);
      if (!state.episode) throw new JudgmentTurnStateError(409, 'judgment_turn_state_not_started');
      const conflict = 'judgment_journal_immutable_conflict';
      const proof = readObject(path + '.value-proof.json');
      if ((proof || state.state === 'finalized') && canonicalJson(proof) !== canonicalJson(input.value_proof ?? null)) {
        throw new JudgmentTurnStateError(409, conflict);
      }
      if (input.value_proof) saveOnce(path + '.value-proof.json', input.value_proof, conflict);
      return saveOnce(path + '.final.json', input.final, conflict);
    });
  }

  async recordApproval(sessionRef: string, input: Approval): Promise<Saved> {
    checkRef(sessionRef, true);
    checkRef(input.approval_turn_hash, true);
    const file = join(this.#root, sessionRef, 'approvals.json');
    return withJournalLock(file + '.lock', async () => {
      const approvals = this.#approvals(sessionRef);
      const prior = approvals.find(row => row.project_code === this.projectCode && row.approval_turn_hash === input.approval_turn_hash);
      if (prior) {
        if (canonicalJson(prior.approval_entry) !== canonicalJson(input.approval_entry)) {
          throw new JudgmentTurnStateError(409, 'judgment_turn_state_approval_conflict');
        }
        return { status: 'already_saved' };
      }
      approvals.push({ ...input, project_code: this.projectCode, created_at: new Date().toISOString() });
      replaceJsonFile(file, { approvals });
      return { status: 'saved' };
    });
  }

  #approvals(sessionRef: string) {
    checkRef(sessionRef, true);
    const file = readObject(join(this.#root, sessionRef, 'approvals.json'));
    if (file && (!Array.isArray(file.approvals) || file.approvals.some(row => !object(row)
      || typeof row.project_code !== 'string' || !object(row.approval_entry)))) throw new Error('judgment_record_corrupt');
    return (file?.approvals ?? []) as ApprovalList['approvals'];
  }

  async listApprovals(sessionRef: string): Promise<ApprovalList> {
    const approvals = this.#approvals(sessionRef).filter(row => row.project_code === this.projectCode);
    return { approvals, coverage: { complete: true, reason: null } };
  }
}
