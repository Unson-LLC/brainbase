import { describe, it, expect } from 'vitest';

import {
  authenticateProject,
  fetchAuthenticatedJson,
  readProjectCodeClaims,
  resolveAuthorizedProjectCodes,
  toolError,
  type AuthenticatedApiDependencies,
  type AuthenticatedProjectContext,
  type RequestProjectPrincipal,
  type ToolResult,
} from '../src/knowledge-event-transport.js';

function encodeSegment(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function tokenWithClaims(claims: unknown): string {
  return `test-token.${encodeSegment(claims)}.signature`;
}

function isToolResult(value: unknown): value is ToolResult {
  return typeof value === 'object' && value !== null && 'status' in value;
}

function makeDependencies(options: {
  token?: string | (() => Promise<string>);
  configuredProjectCodes?: string[];
  principal?: RequestProjectPrincipal;
  fetch?: typeof globalThis.fetch;
  getPrincipalCalls?: { count: number };
} = {}): AuthenticatedApiDependencies {
  const tokenSource = options.token ?? tokenWithClaims({ projectCodes: ['project-a'] });
  const dependencies: AuthenticatedApiDependencies = {
    apiUrl: 'https://brainbase.example',
    configuredProjectCodes: options.configuredProjectCodes,
    tokenManager: {
      getToken: async () => (typeof tokenSource === 'function' ? tokenSource() : tokenSource),
    },
    fetch: options.fetch,
  };
  if (options.principal !== undefined || options.getPrincipalCalls) {
    dependencies.tokenManager.getPrincipal = () => {
      if (options.getPrincipalCalls) options.getPrincipalCalls.count += 1;
      return options.principal;
    };
  }
  return dependencies;
}

type FetchCall = { input: string | URL | Request; init?: RequestInit };

function recordingFetch(
  responder: (input: string | URL | Request, init?: RequestInit) => Response | Promise<Response>,
): { calls: FetchCall[]; fetch: typeof globalThis.fetch } {
  const calls: FetchCall[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ input, init });
    return responder(input, init);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

const context: AuthenticatedProjectContext = { token: 'send-token', scope: ['project-a', 'project-b'] };

describe('toolError', () => {
  it('returns an error result with optional HTTP status and details', () => {
    const details = { field: 'event_id' };
    const result = toolError('error', 'invalid_event', 'event is invalid', ['project-a'], 422, details);

    expect(result).toEqual({
      status: 'error',
      scope: { project_codes: ['project-a'] },
      error: {
        code: 'invalid_event',
        message: 'event is invalid',
        http_status: 422,
        details,
      },
    });
    expect(result).not.toHaveProperty('data');
  });

  it('omits falsy HTTP status and keeps explicitly provided falsy details', () => {
    expect(toolError('unavailable', 'api_unavailable', 'offline', [])).toEqual({
      status: 'unavailable',
      scope: { project_codes: [] },
      error: { code: 'api_unavailable', message: 'offline' },
    });
    expect(toolError('error', 'zero_status', 'no status', ['p'], 0)).toEqual({
      status: 'error',
      scope: { project_codes: ['p'] },
      error: { code: 'zero_status', message: 'no status' },
    });
    expect(toolError('error', 'null_details', 'has null details', ['p'], undefined, null).error).toEqual({
      code: 'null_details',
      message: 'has null details',
      details: null,
    });
    expect(toolError('error', 'false_details', 'has false details', ['p'], 400, false).error).toEqual({
      code: 'false_details',
      message: 'has false details',
      http_status: 400,
      details: false,
    });
  });
});

describe('readProjectCodeClaims', () => {
  it('reads projectCodes and falls back to project_codes', () => {
    expect(readProjectCodeClaims({ projectCodes: ['a', 'b'] })).toEqual(['a', 'b']);
    expect(readProjectCodeClaims({ project_codes: ['c', 'd'] })).toEqual(['c', 'd']);
  });

  it('prefers projectCodes when both keys are arrays, even when it is empty', () => {
    expect(readProjectCodeClaims({ projectCodes: [], project_codes: ['fallback'] })).toEqual([]);
    expect(readProjectCodeClaims({ projectCodes: ['primary'], project_codes: ['fallback'] })).toEqual(['primary']);
  });

  it('filters non-string entries and ignores non-array values without mutating input', () => {
    const claims = {
      projectCodes: ['a', 1, null, 'b', undefined, { code: 'c' }, ''],
      project_codes: ['ignored'],
    };
    const snapshot = structuredClone(claims);

    expect(readProjectCodeClaims(claims)).toEqual(['a', 'b', '']);
    expect(claims).toEqual(snapshot);
    expect(readProjectCodeClaims({ projectCodes: 'a,b' })).toEqual([]);
    expect(readProjectCodeClaims({ project_codes: { 0: 'a' } })).toEqual([]);
    expect(readProjectCodeClaims({})).toEqual([]);
  });
});

describe('resolveAuthorizedProjectCodes', () => {
  it('returns a copy of claims when no host project codes are configured', () => {
    const claims = ['a', 'b'];
    const resolved = resolveAuthorizedProjectCodes(claims, undefined, undefined);

    expect(resolved).toEqual(['a', 'b']);
    expect(resolved).not.toBe(claims);
    expect(resolveAuthorizedProjectCodes(claims, [], undefined)).toEqual(['a', 'b']);
  });

  it('intersects token claims with configured host project codes', () => {
    expect(resolveAuthorizedProjectCodes(['a', 'b', 'c'], ['c', 'a'], undefined)).toEqual(['a', 'c']);
    expect(resolveAuthorizedProjectCodes(['a', 'b'], ['c'], undefined)).toEqual([]);
    expect(resolveAuthorizedProjectCodes([], ['a'], undefined)).toEqual([]);
    expect(resolveAuthorizedProjectCodes(['a', 'a', 'b'], ['a'], undefined)).toEqual(['a', 'a']);
  });

  it('ignores principal codes unless principalOverridesHost is enabled', () => {
    expect(resolveAuthorizedProjectCodes(['a'], ['a'], ['b'])).toEqual(['a']);
    expect(resolveAuthorizedProjectCodes(['a'], ['a'], ['b'], { principalOverridesHost: false })).toEqual(['a']);
  });

  it('replaces the host grant with verified principal codes when overrides are enabled', () => {
    expect(
      resolveAuthorizedProjectCodes(['a', 'b'], ['a', 'host-only'], ['b', 'a'], { principalOverridesHost: true }),
    ).toEqual(['b', 'a']);
    expect(
      resolveAuthorizedProjectCodes([], ['host-only'], ['principal-a', 'principal-b'], { principalOverridesHost: true }),
    ).toEqual(['principal-a', 'principal-b']);
  });

  it('filters invalid principal entries and falls back to host rules when none remain', () => {
    expect(
      resolveAuthorizedProjectCodes(['a'], ['host-a'], ['', 'a', 3, null], { principalOverridesHost: true }),
    ).toEqual(['a']);
    expect(
      resolveAuthorizedProjectCodes(['a', 'b'], ['a'], ['', null], { principalOverridesHost: true }),
    ).toEqual(['a']);
    expect(
      resolveAuthorizedProjectCodes(['a', 'b'], ['a'], undefined, { principalOverridesHost: true }),
    ).toEqual(['a']);
    expect(
      resolveAuthorizedProjectCodes(['a', 'b'], undefined, [], { principalOverridesHost: true }),
    ).toEqual(['a', 'b']);
  });

  it('returns a new array for principal codes rather than the input reference', () => {
    const principal = ['a'];
    const resolved = resolveAuthorizedProjectCodes(['a'], undefined, principal, { principalOverridesHost: true });

    expect(resolved).toEqual(['a']);
    expect(resolved).not.toBe(principal);
  });
});

describe('authenticateProject', () => {
  it('returns the token and resolved scope when no project is required', async () => {
    const token = tokenWithClaims({ projectCodes: ['a', 'b'] });
    const result = await authenticateProject({}, makeDependencies({
      token,
      configuredProjectCodes: ['b'],
    }));

    expect(isToolResult(result)).toBe(false);
    expect(result).toEqual({ token, scope: ['b'] });
  });

  it('accepts a requested project inside the resolved scope', async () => {
    const token = tokenWithClaims({ project_codes: ['a'] });
    const result = await authenticateProject(
      { project_code: 'a' },
      makeDependencies({ token, configuredProjectCodes: ['a'] }),
      { requireProject: true },
    );

    expect(result).toEqual({ token, scope: ['a'] });
  });

  it('reports an unavailable token without leaking other scope', async () => {
    let tokenReads = 0;
    const dependencies = makeDependencies({
      token: async () => {
        tokenReads += 1;
        throw new Error('token refresh failed');
      },
      configuredProjectCodes: ['a'],
    });

    const result = await authenticateProject({ project_code: 'a' }, dependencies, { requireProject: true });

    expect(result).toEqual({
      status: 'unavailable',
      scope: { project_codes: [] },
      error: { code: 'brainbase_auth_unavailable', message: 'token refresh failed' },
    });
    expect(tokenReads).toBe(1);
  });

  it('stringifies non-Error token failures', async () => {
    const dependencies = makeDependencies({
      token: async () => {
        throw 'raw-token-failure';
      },
    });

    const result = await authenticateProject({}, dependencies);

    expect(result).toEqual({
      status: 'unavailable',
      scope: { project_codes: [] },
      error: { code: 'brainbase_auth_unavailable', message: 'raw-token-failure' },
    });
  });

  it('reports malformed tokens as an invalid auth context', async () => {
    const malformedTokens = [
      'no-dot',
      'header.not-json.signature',
      'header.bm90IGpzb24.signature',
    ];

    for (const token of malformedTokens) {
      const result = await authenticateProject({}, makeDependencies({ token }));
      expect(isToolResult(result)).toBe(true);
      if (isToolResult(result)) {
        expect(result.status).toBe('error');
        expect(result.error?.code).toBe('brainbase_auth_context_invalid');
        expect(result.scope).toEqual({ project_codes: [] });
      }
    }

    const shortTokenResult = await authenticateProject({}, makeDependencies({ token: 'only' }));
    expect(shortTokenResult).toEqual({
      status: 'error',
      scope: { project_codes: [] },
      error: { code: 'brainbase_auth_context_invalid', message: 'invalid access token' },
    });
  });

  it('rejects a missing required project', async () => {
    const dependencies = makeDependencies({ token: tokenWithClaims({ projectCodes: ['a'] }) });

    const result = await authenticateProject({}, dependencies, { requireProject: true });

    expect(result).toEqual({
      status: 'error',
      scope: { project_codes: ['a'] },
      error: {
        code: 'brainbase_project_not_accessible',
        message: "project '' is not accessible",
      },
    });
  });

  it('rejects non-string project_code values even when a project is required', async () => {
    const dependencies = makeDependencies({ token: tokenWithClaims({ projectCodes: ['a'] }) });

    const result = await authenticateProject({ project_code: 42 }, dependencies, { requireProject: true });

    expect(result).toEqual({
      status: 'error',
      scope: { project_codes: ['a'] },
      error: {
        code: 'brainbase_project_not_accessible',
        message: "project '' is not accessible",
      },
    });
  });

  it('rejects a requested project outside the resolved scope', async () => {
    const dependencies = makeDependencies({
      token: tokenWithClaims({ projectCodes: ['a', 'b'] }),
      configuredProjectCodes: ['a'],
    });

    const result = await authenticateProject({ project_code: 'b' }, dependencies);

    expect(result).toEqual({
      status: 'error',
      scope: { project_codes: ['a'] },
      error: {
        code: 'brainbase_project_not_accessible',
        message: "project 'b' is not accessible",
      },
    });
  });

  it('uses principal project codes only when principalOverridesHost is set', async () => {
    const token = tokenWithClaims({ projectCodes: ['claimed'] });
    const getPrincipalCalls = { count: 0 };
    const dependencies = makeDependencies({
      token,
      configuredProjectCodes: ['host'],
      principal: { projectCodes: ['principal', 'claimed'] },
      getPrincipalCalls,
    });

    const defaultResult = await authenticateProject({ project_code: 'host' }, dependencies);
    expect(defaultResult).toEqual({
      status: 'error',
      scope: { project_codes: [] },
      error: {
        code: 'brainbase_project_not_accessible',
        message: "project 'host' is not accessible",
      },
    });
    expect(getPrincipalCalls.count).toBe(0);

    const unscopedDefaultResult = await authenticateProject({}, dependencies);
    expect(unscopedDefaultResult).toEqual({ token, scope: [] });
    expect(getPrincipalCalls.count).toBe(0);

    const overrideResult = await authenticateProject({ project_code: 'claimed' }, dependencies, {
      principalOverridesHost: true,
    });
    expect(overrideResult).toEqual({ token, scope: ['claimed'] });
    expect(getPrincipalCalls.count).toBe(1);

    const deniedResult = await authenticateProject({ project_code: 'principal' }, dependencies, {
      principalOverridesHost: true,
    });
    expect(deniedResult).toEqual({
      status: 'error',
      scope: { project_codes: ['claimed'] },
      error: {
        code: 'brainbase_project_not_accessible',
        message: "project 'principal' is not accessible",
      },
    });
  });

  it('handles a missing getPrincipal method when principal overrides are requested', async () => {
    const token = tokenWithClaims({ projectCodes: ['a'] });
    const result = await authenticateProject(
      { project_code: 'a' },
      makeDependencies({ token, configuredProjectCodes: ['a'] }),
      { principalOverridesHost: true },
    );

    expect(result).toEqual({ token, scope: ['a'] });
  });
});

describe('fetchAuthenticatedJson', () => {
  it('sends event arguments with normalized URL, merged headers, and JSON body', async () => {
    const upstream = recordingFetch(() => Response.json({ accepted: true }, { status: 202 }));
    const body = { event_id: 'evt-1', payload: { nested: true } };
    const headers = {
      'x-trace': 'trace-1',
      Authorization: 'Bearer caller-supplied',
      'x-brainbase-projects': 'caller-supplied',
      'content-type': 'text/plain',
    };

    const result = await fetchAuthenticatedJson(
      {
        apiUrl: 'https://brainbase.example///',
        tokenManager: { getToken: async () => 'unused' },
        fetch: upstream.fetch,
      },
      context,
      { method: 'POST', path: '/api/knowledge/events', body, headers },
    );

    expect(upstream.calls).toHaveLength(1);
    expect(upstream.calls[0].input).toBe('https://brainbase.example/api/knowledge/events');
    expect(upstream.calls[0].init).toEqual({
      method: 'POST',
      redirect: 'error',
      headers: {
        'x-trace': 'trace-1',
        Authorization: 'Bearer send-token',
        'x-brainbase-projects': 'project-a,project-b',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    expect(headers).toEqual({
      'x-trace': 'trace-1',
      Authorization: 'Bearer caller-supplied',
      'x-brainbase-projects': 'caller-supplied',
      'content-type': 'text/plain',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload).toEqual({ accepted: true });
      expect(result.payloadParsed).toBe(true);
      expect(result.response.status).toBe(202);
    }
  });

  it('keeps request headers and omits content-type and body for bodyless requests', async () => {
    const upstream = recordingFetch(() => Response.json({ ok: true }));
    const headers = { 'x-purpose': 'read' };

    const result = await fetchAuthenticatedJson(
      {
        apiUrl: 'https://brainbase.example',
        tokenManager: { getToken: async () => 'unused' },
        fetch: upstream.fetch,
      },
      { token: 't', scope: [] },
      { method: 'GET', path: '/api/knowledge/cycles/evt-1', headers },
    );

    expect(upstream.calls[0].init).toEqual({
      method: 'GET',
      redirect: 'error',
      headers: {
        'x-purpose': 'read',
        Authorization: 'Bearer t',
        'x-brainbase-projects': '',
      },
    });
    expect(Object.prototype.hasOwnProperty.call(upstream.calls[0].init, 'body')).toBe(false);
    expect(result.ok).toBe(true);
  });

  it('serializes falsy and null bodies because only undefined is omitted', async () => {
    for (const body of [null, false, 0, '']) {
      const upstream = recordingFetch(() => Response.json({ ok: true }));
      await fetchAuthenticatedJson(
        {
          apiUrl: 'https://brainbase.example',
          tokenManager: { getToken: async () => 'unused' },
          fetch: upstream.fetch,
        },
        context,
        { method: 'POST', path: '/api/knowledge/events', body },
      );

      expect(upstream.calls[0].init?.body).toBe(JSON.stringify(body));
      expect(new Headers(upstream.calls[0].init?.headers).get('content-type')).toBe('application/json');
    }
  });

  it('returns parsed payload for non-2xx responses and lets the caller inspect the response', async () => {
    const upstream = recordingFetch(() => Response.json({ error: 'failed' }, { status: 500 }));

    const result = await fetchAuthenticatedJson(
      {
        apiUrl: 'https://brainbase.example',
        tokenManager: { getToken: async () => 'unused' },
        fetch: upstream.fetch,
      },
      context,
      { method: 'POST', path: '/api/knowledge/events', body: { event_id: 'evt-2' } },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.response.status).toBe(500);
      expect(result.payload).toEqual({ error: 'failed' });
      expect(result.payloadParsed).toBe(true);
    }
  });

  it('treats a JSON null response as parsed', async () => {
    const upstream = recordingFetch(() => new Response('null', { status: 200 }));

    const result = await fetchAuthenticatedJson(
      {
        apiUrl: 'https://brainbase.example',
        tokenManager: { getToken: async () => 'unused' },
        fetch: upstream.fetch,
      },
      context,
      { method: 'GET', path: '/api/knowledge/events/evt-3' },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload).toBeNull();
      expect(result.payloadParsed).toBe(true);
    }
  });

  it('returns a null payload with payloadParsed false when the response is not valid JSON', async () => {
    const upstream = recordingFetch(() => new Response('<html>bad gateway</html>', { status: 502 }));

    const result = await fetchAuthenticatedJson(
      {
        apiUrl: 'https://brainbase.example',
        tokenManager: { getToken: async () => 'unused' },
        fetch: upstream.fetch,
      },
      context,
      { method: 'POST', path: '/api/knowledge/events', body: { event_id: 'evt-4' } },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.response.status).toBe(502);
      expect(result.payload).toBeNull();
      expect(result.payloadParsed).toBe(false);
    }
  });

  it('reports an unavailable API result when the fetch promise rejects', async () => {
    const upstream = recordingFetch(() => Promise.reject(new Error('connect ECONNREFUSED')));

    const result = await fetchAuthenticatedJson(
      {
        apiUrl: 'https://brainbase.example',
        tokenManager: { getToken: async () => 'unused' },
        fetch: upstream.fetch,
      },
      context,
      { method: 'POST', path: '/api/knowledge/events', body: { event_id: 'evt-5' } },
    );

    expect(upstream.calls).toHaveLength(1);
    expect(result).toEqual({
      ok: false,
      result: {
        status: 'unavailable',
        scope: { project_codes: ['project-a', 'project-b'] },
        error: { code: 'brainbase_api_unavailable', message: 'connect ECONNREFUSED' },
      },
    });
  });

  it('catches synchronous fetch throws and stringifies non-Error failures', async () => {
    const syncThrow = (() => {
      throw 'sync-transport-failure';
    }) as unknown as typeof globalThis.fetch;

    const result = await fetchAuthenticatedJson(
      {
        apiUrl: 'https://brainbase.example',
        tokenManager: { getToken: async () => 'unused' },
        fetch: syncThrow,
      },
      context,
      { method: 'POST', path: '/api/knowledge/events', body: { event_id: 'evt-6' } },
    );

    expect(result).toEqual({
      ok: false,
      result: {
        status: 'unavailable',
        scope: { project_codes: ['project-a', 'project-b'] },
        error: { code: 'brainbase_api_unavailable', message: 'sync-transport-failure' },
      },
    });
  });

  it('uses globalThis.fetch when no fetch dependency is supplied', async () => {
    const originalFetch = globalThis.fetch;
    const calls: FetchCall[] = [];
    const stub = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ input, init });
      return Response.json({ used: 'global' });
    }) as typeof globalThis.fetch;
    globalThis.fetch = stub;

    try {
      const result = await fetchAuthenticatedJson(
        {
          apiUrl: 'https://brainbase.example',
          tokenManager: { getToken: async () => 'unused' },
        },
        context,
        { method: 'GET', path: '/api/knowledge/events' },
      );

      expect(calls).toHaveLength(1);
      expect(calls[0].input).toBe('https://brainbase.example/api/knowledge/events');
      expect(result.ok).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
