import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  MemoryMeetingSourceCredentialStore, NativeMcpRuntime, createMcpOAuthConnectionAdapter,
} from '../../src/meeting-source-connection.js';
import type { MeetingSourceConnectionRecord } from '../../src/meeting-source-connection.js';
import { listMeetings, readTranscript } from '../../src/meeting-source-reader.js';
import type { OrganizationConnectionStateRecord } from '../../src/organization-connection.js';
import { HOSTED_LIMITS, resolveHostedTwinConfig, startHostedTwin } from '../../src/testing/digital-twin/hosted.js';

const PUBLIC = 'https://twin.example.test';
const providers = ['tactiq', 'plaud'] as const;

describe('resolveHostedTwinConfig', () => {
  it('serves beyond loopback only for an https origin given by configuration', () => {
    expect(resolveHostedTwinConfig({ PORT: '8080', TWIN_PUBLIC_ORIGIN: `${PUBLIC}/` }))
      .toEqual({ publicOrigin: PUBLIC, host: '0.0.0.0', port: 8080 });
    expect(resolveHostedTwinConfig({ PORT: '9000', TWIN_PUBLIC_ORIGIN: 'http://localhost:9000' }))
      .toEqual({ publicOrigin: 'http://localhost:9000', host: '127.0.0.1', port: 9000 });
  });

  it('falls back to loopback without an origin, and refuses that on Cloud Run', () => {
    expect(resolveHostedTwinConfig({})).toEqual({ host: '127.0.0.1', port: 8080 });
    expect(() => resolveHostedTwinConfig({ K_SERVICE: 'twin' })).toThrow(/TWIN_PUBLIC_ORIGIN is required/);
  });

  it.each([
    'http://twin.example.test', `${PUBLIC}/tactiq`, `${PUBLIC}?x=1`, 'https://user@twin.example.test', 'not a url',
  ])('rejects the origin %s', origin => {
    expect(() => resolveHostedTwinConfig({ TWIN_PUBLIC_ORIGIN: origin })).toThrow(/TWIN_PUBLIC_ORIGIN/);
  });

  it('lets TWIN_BIND_HOST open a loopback origin to a published container port, and only with an origin', () => {
    expect(resolveHostedTwinConfig({ TWIN_PUBLIC_ORIGIN: 'http://localhost:8080', TWIN_BIND_HOST: '0.0.0.0' }))
      .toEqual({ publicOrigin: 'http://localhost:8080', host: '0.0.0.0', port: 8080 });
    expect(resolveHostedTwinConfig({ TWIN_PUBLIC_ORIGIN: PUBLIC, TWIN_BIND_HOST: '127.0.0.1' }))
      .toEqual({ publicOrigin: PUBLIC, host: '127.0.0.1', port: 8080 });
    expect(resolveHostedTwinConfig({ TWIN_PUBLIC_ORIGIN: PUBLIC, TWIN_BIND_HOST: '' }))
      .toEqual({ publicOrigin: PUBLIC, host: '0.0.0.0', port: 8080 });
    expect(() => resolveHostedTwinConfig({ TWIN_BIND_HOST: '0.0.0.0' })).toThrow(/needs TWIN_PUBLIC_ORIGIN/);
    expect(() => resolveHostedTwinConfig({ TWIN_PUBLIC_ORIGIN: PUBLIC, TWIN_BIND_HOST: '::' })).toThrow(/TWIN_BIND_HOST/);
  });

  it.each(['', '0', '-1', '201', '1.5', '1e2', ' 10', 'ten'])('rejects meeting count %j', count => {
    expect(() => resolveHostedTwinConfig({ TWIN_SEED_MEETINGS_PER_PROVIDER: count }))
      .toThrow(/TWIN_SEED_MEETINGS_PER_PROVIDER/);
  });

  it.each(['-1', '65536', '80.5', 'http'])('rejects PORT=%s', port => {
    expect(() => resolveHostedTwinConfig({ PORT: port })).toThrow(/PORT/);
  });
});

describe('startHostedTwin', () => {
  it('refuses a public listener without a configured origin', async () => {
    await expect(startHostedTwin({ host: '0.0.0.0', port: 0 })).rejects.toThrow(/configured public origin/);
  });

  it('names every OAuth and resource URL under the configured origin, for both providers on one listener', async () => {
    const twin = await startHostedTwin({ publicOrigin: PUBLIC, host: '127.0.0.1', port: 0 });
    const local = `http://127.0.0.1:${twin.port}`;
    // Headers a proxy might set must not change the origin.
    const headers = { 'x-forwarded-host': 'attacker.example.test', 'x-forwarded-proto': 'http' };
    try {
      expect(twin.origin).toBe(PUBLIC);
      for (const provider of providers) {
        const issuer = `${PUBLIC}/${provider}`;
        const server = await fetch(`${local}/.well-known/oauth-authorization-server/${provider}`, { headers });
        expect(server.status).toBe(200);
        expect(await server.json()).toMatchObject({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          registration_endpoint: `${issuer}/register`,
          code_challenge_methods_supported: ['S256'],
        });
        const resource = await fetch(`${local}/.well-known/oauth-protected-resource/${provider}/mcp`, { headers });
        expect(await resource.json()).toEqual({
          resource: `${issuer}/mcp`, authorization_servers: [issuer], bearer_methods_supported: ['header'],
        });
        const mcp = await fetch(`${local}/${provider}/mcp`, { method: 'POST', headers });
        expect(mcp.status).toBe(401);
        expect(mcp.headers.get('www-authenticate'))
          .toContain(`resource_metadata="${PUBLIC}/.well-known/oauth-protected-resource/${provider}/mcp"`);
      }
    } finally {
      await twin.close();
    }
  });

  it('uses its loopback address as the origin when none is configured', async () => {
    const twin = await startHostedTwin({ host: '127.0.0.1', port: 0 });
    try {
      expect(twin.origin).toBe(`http://127.0.0.1:${twin.port}`);
      const metadata = await (await fetch(`${twin.origin}/.well-known/oauth-authorization-server/plaud`)).json();
      expect(metadata.issuer).toBe(`${twin.origin}/plaud`);
      expect(await (await fetch(`${twin.origin}/healthz`)).json()).toEqual({ ok: true });
    } finally {
      await twin.close();
    }
  });

  it('keeps the control plane and the other provider Twins closed', async () => {
    const twin = await startHostedTwin({ host: '127.0.0.1', port: 0 });
    try {
      for (const path of ['/__twin/state', '/slack/api/auth.test', '/google/oauth2/token', '/user_management/authorize', '/']) {
        expect((await fetch(`${twin.origin}${path}`)).status, path).toBe(404);
      }
    } finally {
      await twin.close();
    }
  });

  it('issues no code and no redirect for an unregistered client or redirect_uri', async () => {
    const twin = await startHostedTwin({ host: '127.0.0.1', port: 0 });
    try {
      const registered = await fetch(`${twin.origin}/tactiq/register`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ redirect_uris: ['http://127.0.0.1/callback'] }),
      });
      const { client_id } = await registered.json();
      const challenge = createHash('sha256').update('v'.repeat(43)).digest('base64url');
      const attempt = (params: Record<string, string>) => fetch(`${twin.origin}/tactiq/authorize?${new URLSearchParams({
        response_type: 'code', code_challenge_method: 'S256', code_challenge: challenge, client_id,
        redirect_uri: 'http://127.0.0.1/callback', ...params,
      })}`, { redirect: 'manual' });
      for (const params of [
        { redirect_uri: 'http://127.0.0.1/other' }, { client_id: 'unknown' }, { code_challenge_method: 'plain' },
        { response_type: 'token' }, { resource: `${twin.origin}/plaud/mcp` },
      ]) {
        const response = await attempt(params);
        expect(response.status).toBe(400);
        expect(response.headers.get('location')).toBeNull();
      }
      expect(twin.snapshot().meetingCodes).toEqual([]);
      const ok = await attempt({ state: 'opaque' });
      expect(ok.status).toBe(302);
      const location = new URL(ok.headers.get('location')!);
      expect(location.origin + location.pathname).toBe('http://127.0.0.1/callback');
      expect(location.searchParams.get('state')).toBe('opaque');
      expect(location.searchParams.get('iss')).toBe(`${twin.origin}/tactiq`);
      expect(twin.snapshot().meetingCodes).toHaveLength(1);
    } finally {
      await twin.close();
    }
  });

  it.each(providers.flatMap(provider => [undefined, '1', '200'].map(count => ({ provider, count }))))(
    '$provider syncs with seed count $count through the product OAuth adapter',
    async ({ provider, count }) => {
      const twin = await startHostedTwin(resolveHostedTwinConfig({ PORT: '0', TWIN_SEED_MEETINGS_PER_PROVIDER: count }));
      try {
        const credentials = new MemoryMeetingSourceCredentialStore();
        const serverUrlFor = (name: string) => name === 'tactiq' ? twin.urls.tactiqMcp : twin.urls.plaudMcp;
        const adapter = createMcpOAuthConnectionAdapter({
          credentials, serverUrlFor, redirectUrl: 'http://127.0.0.1/callback', issueConnectionId: () => 'twin-connection',
        });
        const binding = { tenantId: 'fixture-tenant', personId: 'fixture-person' };
        const state = 'fixture-state';
        const { authorizationUrl } = await adapter.createAuthorization({ provider, binding, state, intent: {} });
        expect(authorizationUrl.startsWith(`${twin.origin}/${provider}/authorize?`)).toBe(true);
        const redirect = await fetch(authorizationUrl, { redirect: 'manual' });
        expect(redirect.status).toBe(302);
        const callback = new URL(redirect.headers.get('location')!);
        expect(callback.searchParams.get('state')).toBe(state);
        const stateHash = createHash('sha256').update(state, 'utf8').digest('hex');
        await adapter.exchangeAuthorizationCode({
          provider, binding, code: callback.searchParams.get('code')!,
          state: { stateHash } as OrganizationConnectionStateRecord,
        });
        // The code is consumed by the exchange.
        expect(twin.snapshot().meetingCodes).toEqual([]);

        const connection: MeetingSourceConnectionRecord = {
          connectionId: 'twin-connection', tenantId: binding.tenantId, provider, scope: 'personal',
          ownerPersonId: binding.personId, orgId: null, backend: { kind: 'native', ref: null },
          capabilities: [], status: 'connected', revision: 1, lastVerifiedAt: null,
        };
        const runtime = new NativeMcpRuntime({ credentials, serverUrlFor });
        const callTool = (name: string, args: Record<string, unknown>) => runtime.callTool(connection, name, args);
        const now = Date.now();
        const listed = await listMeetings({
          provider, callTool, since: new Date(now - 7 * 86_400_000).toISOString(), until: new Date(now + 86_400_000).toISOString(),
        });
        expect(listed).toMatchObject({ status: 'ok', complete: true });
        const expectedIds = ['twin-meeting-kickoff', 'twin-meeting-weekly'];
        if (count === '1') expectedIds.shift();
        if (count === '200') {
          expectedIds.push(...Array.from({ length: 198 }, (_, index) => `twin-meeting-${index + 3}`));
          if (provider === 'tactiq') {
            const result = await callTool('list_recent_meetings', {});
            expect(JSON.parse((result as { content: { text: string }[] }).content[0].text).meetings).toHaveLength(200);
          }
        }
        expect(listed.status === 'ok' && listed.meetings.map(item => item.externalId).sort())
          .toEqual(expectedIds.sort());
        expect(await readTranscript({ provider, callTool, meetingId: 'twin-meeting-weekly' }))
          .toMatchObject({ status: 'complete', segments: [{ text: expect.stringContaining('合成データ') }, {}, {}] });
      } finally {
        await twin.close();
      }
    },
  );

  describe('limits on what anyone can create', () => {
    const redirect = 'http://127.0.0.1/callback';
    const verifier = 'v'.repeat(43);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    async function setup() {
      let now = Date.parse('2026-12-13T00:00:00Z');
      const twin = await startHostedTwin({ host: '127.0.0.1', port: 0, clock: () => now });
      const register = async () => (await (await fetch(`${twin.origin}/tactiq/register`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [redirect] }),
      })).json()).client_id as string;
      const authorize = (client_id: string) => fetch(`${twin.origin}/tactiq/authorize?${new URLSearchParams({
        response_type: 'code', code_challenge_method: 'S256', code_challenge: challenge, client_id, redirect_uri: redirect,
      })}`, { redirect: 'manual' });
      const exchange = (client_id: string, code: string) => fetch(`${twin.origin}/tactiq/token`, {
        method: 'POST', body: new URLSearchParams({
          grant_type: 'authorization_code', client_id, code, code_verifier: verifier, redirect_uri: redirect,
        }),
      });
      const refresh = (client_id: string, refresh_token: string) => fetch(`${twin.origin}/tactiq/token`, {
        method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', client_id, refresh_token }),
      });
      return { twin, register, authorize, exchange, refresh, advance: (ms: number) => { now += ms; } };
    }
    const codeOf = (response: Response) => new URL(response.headers.get('location')!).searchParams.get('code')!;

    it('expires an unused code after its TTL', async () => {
      const { twin, register, authorize, exchange, advance } = await setup();
      try {
        const client = await register();
        const code = codeOf(await authorize(client));
        advance(HOSTED_LIMITS.CODE_TTL_MS);
        const response = await exchange(client, code);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'invalid_grant' });
        expect(twin.snapshot().meetingCodes).toEqual([]);
        // A code used inside its TTL still works.
        const fresh = codeOf(await authorize(client));
        advance(HOSTED_LIMITS.CODE_TTL_MS - 1);
        expect((await exchange(client, fresh)).status).toBe(200);
      } finally {
        await twin.close();
      }
    });

    it.each(['expiry', 'eviction'])('drops unused codes when their client is removed by %s', async reason => {
      const { twin, register, authorize, exchange, advance } = await setup();
      try {
        const client = await register();
        if (reason === 'expiry') advance(HOSTED_LIMITS.CLIENT_TTL_MS - 1);
        const code = codeOf(await authorize(client));
        if (reason === 'expiry') {
          advance(1);
          await fetch(`${twin.origin}/healthz`);
        } else {
          for (let index = 0; index < HOSTED_LIMITS.MAX_CLIENTS; index += 1) await register();
        }
        expect(twin.snapshot().meetingCodes).toEqual([]);
        const response = await exchange(client, code);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'invalid_grant' });
      } finally {
        await twin.close();
      }
    });

    it('expires a refresh grant at its issuance deadline even after a successful refresh', async () => {
      const { twin, register, authorize, exchange, refresh, advance } = await setup();
      try {
        const client = await register();
        const tokens = await (await exchange(client, codeOf(await authorize(client)))).json();
        advance(HOSTED_LIMITS.GRANT_TTL_MS - 1);
        const refreshed = await refresh(client, tokens.refresh_token);
        expect(refreshed.status).toBe(200);
        advance(1);
        const expired = await refresh(client, tokens.refresh_token);
        expect(expired.status).toBe(400);
        expect(await expired.json()).toEqual({ error: 'invalid_grant' });
        expect(twin.snapshot().meetingGrants).toEqual([]);
        expect(twin.snapshot().meetingAccess).toEqual([]);
      } finally {
        await twin.close();
      }
    });

    it('evicts the oldest refresh grant when the grant limit is exceeded', async () => {
      const { twin, register, authorize, exchange, refresh } = await setup();
      try {
        const client = await register();
        const grants: string[] = [];
        for (let index = 0; index <= HOSTED_LIMITS.MAX_GRANTS; index += 1) {
          const tokens = await (await exchange(client, codeOf(await authorize(client)))).json();
          grants.push(tokens.refresh_token);
        }
        expect(twin.snapshot().meetingGrants.map(([id]) => id)).toEqual(grants.slice(1));
        expect(twin.snapshot().meetingAccess).toHaveLength(HOSTED_LIMITS.MAX_GRANTS);
        const evicted = await refresh(client, grants[0]);
        expect(evicted.status).toBe(400);
        expect(await evicted.json()).toEqual({ error: 'invalid_grant' });
        expect((await refresh(client, grants[1])).status).toBe(200);
      } finally {
        await twin.close();
      }
    });

    it('expires a client after its TTL, while a grant it already holds keeps refreshing', async () => {
      const { twin, register, authorize, exchange, refresh, advance } = await setup();
      try {
        const client = await register();
        const tokens = await (await exchange(client, codeOf(await authorize(client)))).json();
        advance(HOSTED_LIMITS.CLIENT_TTL_MS);
        expect((await authorize(client)).status).toBe(400);
        expect(twin.snapshot().meetingClients).toEqual([]);
        const refreshed = await refresh(client, tokens.refresh_token);
        expect(refreshed.status).toBe(200);
        // The access token from the first exchange has expired and is gone.
        expect(twin.snapshot().meetingAccess.map(([token]) => token)).not.toContain(tokens.access_token);
      } finally {
        await twin.close();
      }
    });

    it('keeps at most MAX_CLIENTS clients and MAX_CODES codes, dropping the oldest', async () => {
      const { twin, register, authorize } = await setup();
      try {
        const clients: string[] = [];
        for (let index = 0; index <= HOSTED_LIMITS.MAX_CLIENTS; index += 1) clients.push(await register());
        expect(twin.snapshot().meetingClients.map(([id]) => id)).toEqual(clients.slice(1));
        expect((await authorize(clients[0])).status).toBe(400);
        const codes: string[] = [];
        for (let index = 0; index <= HOSTED_LIMITS.MAX_CODES; index += 1) codes.push(codeOf(await authorize(clients[1])));
        expect(twin.snapshot().meetingCodes.map(([code]) => code)).toEqual(codes.slice(1));
      } finally {
        await twin.close();
      }
    });
  });
});
