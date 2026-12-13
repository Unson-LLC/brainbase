import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildJudgmentRequest,
  createInlineJudgmentResolver,
  createRemoteJudgmentResolver,
  isCredentialTransportSafe,
  JudgmentResolverError,
  NO_JUDGMENT_HOST_AUTH,
  processJudgmentHook,
  resolveLocalJudgment,
  type JudgmentHostAuthPort,
  type JudgmentRequest
} from '../src/judgment-host.js';

const dirs: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'brainbase-remote-resolver-'));
  dirs.push(dir);
  return dir;
}

const LOOPBACK = 'http://127.0.0.1:39999/resolve';
const REMOTE_HTTPS = 'https://resolver.example.test/resolve';
const REMOTE_HTTP = 'http://resolver.example.test/resolve';

function requestFor(root: string): JudgmentRequest {
  return buildJudgmentRequest(
    { prompt: 'Evaluate this request', session_id: 'session-1', turn_id: 'turn-1' },
    { env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: root } }
  );
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function managedFetch() {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as JudgmentRequest;
    return jsonResponse(200, { management_status: 'managed', receipt: await resolveLocalJudgment(request) });
  });
}

function headersOf(fetchImpl: ReturnType<typeof vi.fn>, call = 0): Record<string, string> {
  return (fetchImpl.mock.calls[call][1] as RequestInit).headers as Record<string, string>;
}

function bearer(token: string): JudgmentHostAuthPort {
  return { authorize: vi.fn(() => ({ scheme: 'bearer' as const, token })) };
}

describe('Judgment Host auth port: default (not injected)', () => {
  it('sends no Authorization header and returns the managed receipt', async () => {
    const root = await tempDir();
    const fetchImpl = managedFetch();
    const resolver = createRemoteJudgmentResolver({ endpoint: REMOTE_HTTP, fetch: fetchImpl });
    const receipt = await resolver(requestFor(root));
    expect(receipt.turn_id).toBe('turn-1');
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(headersOf(fetchImpl)).toEqual({ 'content-type': 'application/json' });
    expect((fetchImpl.mock.calls[0][1] as RequestInit).redirect).toBe('error');
    expect(await NO_JUDGMENT_HOST_AUTH.authorize({ endpoint: new URL(LOOPBACK), attempt: 1 })).toBeNull();
  });

  it('keeps the OSS Host lifecycle unchanged: the Host still verifies and adopts the receipt', async () => {
    const root = await tempDir();
    const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: root };
    const resolver = createRemoteJudgmentResolver({ endpoint: LOOPBACK, fetch: managedFetch() });
    const output = await processJudgmentHook(
      { hook_event_name: 'UserPromptSubmit', prompt: 'Evaluate this request', session_id: 'session-1', turn_id: 'turn-1' },
      { env, resolver }
    );
    expect(output).toMatchObject({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit' } });
  });

  it('lets the Host reject a receipt the remote Resolver tampered with', async () => {
    const root = await tempDir();
    const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: root };
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const receipt = await resolveLocalJudgment(JSON.parse(String(init?.body)) as JudgmentRequest);
      return jsonResponse(200, { management_status: 'managed', receipt: { ...receipt, turn_id: 'other' } });
    });
    const resolver = createRemoteJudgmentResolver({ endpoint: LOOPBACK, fetch: fetchImpl });
    await expect(processJudgmentHook(
      { hook_event_name: 'UserPromptSubmit', prompt: 'Evaluate this request', session_id: 'session-1', turn_id: 'turn-1' },
      { env, resolver }
    )).rejects.toThrow('judgment_receipt_turn_mismatch');
  });
});

describe('Judgment Host auth port: injected', () => {
  it('sends the injected bearer credential over https and asks the port with the endpoint and attempt', async () => {
    const root = await tempDir();
    const fetchImpl = managedFetch();
    const auth = bearer('token-value');
    const resolver = createRemoteJudgmentResolver({ endpoint: REMOTE_HTTPS, fetch: fetchImpl, auth });
    await resolver(requestFor(root));
    expect(headersOf(fetchImpl).authorization).toBe('Bearer token-value');
    expect(auth.authorize).toHaveBeenCalledExactlyOnceWith({ endpoint: new URL(REMOTE_HTTPS), attempt: 1 });
  });

  it.each([LOOPBACK, 'http://localhost:8080/resolve', 'http://[::1]:8080/resolve'])(
    'allows a credential over plain http only to loopback (%s)',
    async (endpoint) => {
      const fetchImpl = managedFetch();
      const resolver = createRemoteJudgmentResolver({ endpoint, fetch: fetchImpl, auth: bearer('t') });
      await resolver(requestFor(await tempDir()));
      expect(headersOf(fetchImpl).authorization).toBe('Bearer t');
    }
  );

  it('refuses to send a credential over plain http off loopback, and sends nothing', async () => {
    const fetchImpl = managedFetch();
    const resolver = createRemoteJudgmentResolver({ endpoint: REMOTE_HTTP, fetch: fetchImpl, auth: bearer('t') });
    await expect(resolver(requestFor(await tempDir()))).rejects.toMatchObject({
      reason: 'judgment_host_auth_transport_unsafe', transient: false
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(isCredentialTransportSafe(new URL(REMOTE_HTTP))).toBe(false);
  });

  it('fails closed when the port throws: no unauthenticated fallback, no secret in the error', async () => {
    const fetchImpl = managedFetch();
    const auth: JudgmentHostAuthPort = { authorize: () => { throw new Error('secret-value expired'); } };
    const resolver = createRemoteJudgmentResolver({ endpoint: LOOPBACK, fetch: fetchImpl, auth });
    const error = await resolver(requestFor(await tempDir())).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(JudgmentResolverError);
    expect(error).toMatchObject({ reason: 'judgment_host_auth_unavailable', transient: false });
    expect(String((error as Error).message)).not.toContain('secret-value');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    { scheme: 'bearer', token: '' },
    { scheme: 'bearer', token: 'two words' },
    { scheme: 'bearer', token: 'line\nbreak' },
    { scheme: 'basic', token: 'abc' },
    'Bearer abc'
  ])('fails closed on a malformed credential %j', async (credential) => {
    const fetchImpl = managedFetch();
    const auth = { authorize: () => credential } as unknown as JudgmentHostAuthPort;
    const resolver = createRemoteJudgmentResolver({ endpoint: LOOPBACK, fetch: fetchImpl, auth });
    await expect(resolver(requestFor(await tempDir()))).rejects.toMatchObject({ reason: 'judgment_host_auth_invalid' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'judgment_host_unauthorized'],
    [403, 'judgment_host_forbidden']
  ])('treats HTTP %i as terminal (%s) even when the body is not JSON', async (status, reason) => {
    const fetchImpl = vi.fn(async () => new Response('<html>denied</html>', { status }));
    const resolver = createRemoteJudgmentResolver({ endpoint: LOOPBACK, fetch: fetchImpl, auth: bearer('t') });
    await expect(resolver(requestFor(await tempDir()))).rejects.toMatchObject({ reason, httpStatus: status, transient: false });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('asks the port again on a retry, so a refreshed credential is used', async () => {
    const tokens = ['first', 'second'];
    const auth: JudgmentHostAuthPort = { authorize: vi.fn(() => ({ scheme: 'bearer' as const, token: tokens.shift() ?? 'x' })) };
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (fetchImpl.mock.calls.length === 1) return jsonResponse(503, { reason: 'brainbase_api_unavailable' });
      return managedFetch()(url, init);
    });
    const resolver = createRemoteJudgmentResolver({ endpoint: LOOPBACK, fetch: fetchImpl, auth });
    await resolver(requestFor(await tempDir()));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(headersOf(fetchImpl, 0).authorization).toBe('Bearer first');
    expect(headersOf(fetchImpl, 1).authorization).toBe('Bearer second');
    expect(auth.authorize).toHaveBeenNthCalledWith(2, { endpoint: new URL(LOOPBACK), attempt: 2 });
  });
});

describe('remote Resolver transport', () => {
  it('retries transport failures up to maxAttempts and then reports the last reason', async () => {
    const fetchImpl = vi.fn(async () => { throw new TypeError('fetch failed'); });
    const resolver = createRemoteJudgmentResolver({ endpoint: LOOPBACK, fetch: fetchImpl, maxAttempts: 2 });
    await expect(resolver(requestFor(await tempDir()))).rejects.toMatchObject({
      reason: 'judgment_host_transport_failed', transient: true
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not retry a permanent reported reason and passes only well-formed reasons through', async () => {
    const permanent = vi.fn(async () => jsonResponse(422, { reason: 'judgment_resolution_input_invalid' }));
    await expect(createRemoteJudgmentResolver({ endpoint: LOOPBACK, fetch: permanent })(requestFor(await tempDir())))
      .rejects.toMatchObject({ reason: 'judgment_resolution_input_invalid', httpStatus: 422, transient: false });
    expect(permanent).toHaveBeenCalledOnce();

    const unsafeReason = vi.fn(async () => jsonResponse(500, { reason: 'https://internal.example.test/token=abc' }));
    await expect(createRemoteJudgmentResolver({ endpoint: LOOPBACK, fetch: unsafeReason })(requestFor(await tempDir())))
      .rejects.toMatchObject({ reason: 'judgment_host_response_invalid' });
  });

  it('rejects an unmanaged 200 response and a non-JSON body', async () => {
    const unmanaged = vi.fn(async () => jsonResponse(200, { management_status: 'unmanaged', reason: 'judgment_receipt_missing' }));
    await expect(createRemoteJudgmentResolver({ endpoint: LOOPBACK, fetch: unmanaged })(requestFor(await tempDir())))
      .rejects.toMatchObject({ reason: 'judgment_receipt_missing' });
    const html = vi.fn(async () => new Response('<html/>', { status: 200 }));
    await expect(createRemoteJudgmentResolver({ endpoint: LOOPBACK, fetch: html })(requestFor(await tempDir())))
      .rejects.toMatchObject({ reason: 'judgment_host_response_invalid' });
  });

  it('times out an attempt and reports it as transient', async () => {
    const fetchImpl = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const resolver = createRemoteJudgmentResolver({ endpoint: LOOPBACK, fetch: fetchImpl, timeoutMs: 5, maxAttempts: 1 });
    await expect(resolver(requestFor(await tempDir()))).rejects.toMatchObject({ reason: 'judgment_host_timeout', transient: true });
  });

  it.each(['not a url', 'ftp://resolver.example.test/'])('rejects an invalid endpoint %s at construction', (endpoint) => {
    expect(() => createRemoteJudgmentResolver({ endpoint, fetch: managedFetch() }))
      .toThrow('judgment_host_endpoint_invalid');
  });

  it('rejects an out-of-range maxAttempts', () => {
    expect(() => createRemoteJudgmentResolver({ endpoint: LOOPBACK, fetch: managedFetch(), maxAttempts: 6 }))
      .toThrow('judgment_resolver_option_invalid');
  });
});

describe('inline Resolver', () => {
  it('returns the managed receipt from the callback', async () => {
    const root = await tempDir();
    const resolver = createInlineJudgmentResolver(async (request) => ({
      management_status: 'managed', receipt: await resolveLocalJudgment(request)
    }));
    await expect(resolver(requestFor(root))).resolves.toMatchObject({ turn_id: 'turn-1' });
  });

  it('calls the callback exactly once on timeout and aborts it', async () => {
    let signal: AbortSignal | undefined;
    const callback = vi.fn((_request: JudgmentRequest, context: { signal: AbortSignal }) => {
      signal = context.signal;
      return new Promise(() => undefined);
    });
    const resolver = createInlineJudgmentResolver(callback, { timeoutMs: 5 });
    await expect(resolver(requestFor(await tempDir()))).rejects.toMatchObject({ reason: 'judgment_host_timeout', transient: false });
    expect(callback).toHaveBeenCalledOnce();
    expect(signal?.aborted).toBe(true);
  });

  it('passes through only allowed reasons and hides others', async () => {
    const allowed = createInlineJudgmentResolver(
      () => ({ management_status: 'unmanaged', reason: 'brainbase_auth_unavailable' }),
      { allowedReasons: ['brainbase_auth_unavailable'] }
    );
    await expect(allowed(requestFor(await tempDir()))).rejects.toMatchObject({ reason: 'brainbase_auth_unavailable' });
    const hidden = createInlineJudgmentResolver(() => { throw new Error('internal detail'); });
    await expect(hidden(requestFor(await tempDir()))).rejects.toMatchObject({ reason: 'judgment_host_bridge_failed' });
  });
});
