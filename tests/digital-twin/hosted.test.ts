import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  MemoryMeetingSourceCredentialStore, NativeMcpRuntime, createMcpOAuthConnectionAdapter,
} from '../../src/meeting-source-connection.js';
import type { MeetingSourceConnectionRecord } from '../../src/meeting-source-connection.js';
import { listMeetings, readTranscript } from '../../src/meeting-source-reader.js';
import type { OrganizationConnectionStateRecord } from '../../src/organization-connection.js';
import { resolveHostedTwinConfig, startHostedTwin } from '../../src/testing/digital-twin/hosted.js';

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

  it.each(['-1', '65536', '80.5', 'http'])('rejects PORT=%s', port => {
    expect(() => resolveHostedTwinConfig({ PORT: port })).toThrow(/PORT/);
  });
});

describe('startHostedTwin', () => {
  it('refuses a public listener without an https origin', async () => {
    await expect(startHostedTwin({ host: '0.0.0.0', port: 0 })).rejects.toThrow(/https public origin/);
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

  it.each(providers)('%s connects, syncs and reads a transcript through the product OAuth adapter', async provider => {
    const twin = await startHostedTwin({ host: '127.0.0.1', port: 0 });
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
      expect(listed).toMatchObject({ status: 'ok' });
      expect(listed.status === 'ok' && listed.meetings.map(item => item.externalId).sort())
        .toEqual(['twin-meeting-kickoff', 'twin-meeting-weekly']);
      expect(await readTranscript({ provider, callTool, meetingId: 'twin-meeting-weekly' }))
        .toMatchObject({ status: 'complete', segments: [{ text: expect.stringContaining('合成データ') }, {}, {}] });
    } finally {
      await twin.close();
    }
  });
});
