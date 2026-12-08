import { expect, it, vi } from 'vitest';
import { NativeMcpRuntime, MemoryMeetingSourceCredentialStore } from '../../src/meeting-source-connection.js';
import type { MeetingSourceConnectionRecord } from '../../src/meeting-source-connection.js';
import { listMeetings, readTranscript } from '../../src/meeting-source-reader.js';
import { startDigitalTwin } from '../../src/testing/digital-twin/index.js';
import { now, seed } from './fixtures.js';
import { useLoopbackGuard } from './loopback-guard.js';

useLoopbackGuard();

it.each(['tactiq', 'plaud'] as const)('%s native runtime reads data, classifies failures and reconnects', async provider => {
  const twin = await startDigitalTwin({ seed });
  const original = globalThis.fetch;
  const guard = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== twin.origin) throw new Error(`Unexpected native MCP destination ${url.origin}`);
    return original(input, { ...init, redirect: 'error' });
  });
  try {
    const credentials = new MemoryMeetingSourceCredentialStore();
    const connection: MeetingSourceConnectionRecord = {
      connectionId: 'fixture-connection', tenantId: 'fixture-tenant', provider, scope: 'personal',
      ownerPersonId: 'fixture-owner', orgId: null, backend: { kind: 'native', ref: null },
      capabilities: [], status: 'connected', revision: 1, lastVerifiedAt: null,
    };
    const binding = { tenantId: connection.tenantId, personId: 'fixture-owner' };
    const reissue = () => credentials.write(connection.connectionId, {
      provider, binding, serverUrl: '', clientInformation: { client_id: 'fixture-client' },
      tokens: twin.control.meetings.issueTokens(provider, 'fixture-user'), connectedAt: now,
    });
    await reissue();
    const clock = () => new Date(twin.state.snapshot().now);
    const runtime = new NativeMcpRuntime({
      credentials, now: clock, serverUrlFor: provider => provider === 'tactiq' ? twin.urls.tactiqMcp : twin.urls.plaudMcp,
    });
    const callTool = (name: string, args: Record<string, unknown>) => runtime.callTool(connection, name, args);
    const list = () => listMeetings({ provider, callTool, since: '2026-12-01T00:00:00Z', until: '2026-12-03T00:00:00Z', now: clock });
    const transcript = () => readTranscript({ provider, callTool, meetingId: 'fixture-meeting', now: clock });
    const match = provider === 'tactiq' ? 'tool:search_meetings' : 'tool:list_files';

    expect(await list()).toMatchObject({ status: 'ok', meetings: [{ externalId: 'fixture-meeting' }] });
    expect(await transcript()).toMatchObject({ status: 'complete', segments: [{ text: 'Fixture transcript', startMs: 1000 }] });

    twin.inject({ provider, match, respond: { duplicateIds: true } });
    expect(await list()).toMatchObject({ status: 'ok', meetings: [{ externalId: 'fixture-meeting' }] });
    twin.inject({ provider, match, respond: { emptyList: true } });
    expect(await list()).toMatchObject({ status: 'ok', meetings: [] });

    twin.inject({ provider, match, respond: { status: 500 } });
    expect(await list()).toMatchObject({ status: 'failed', failure: { reason: 'provider_error' } });
    twin.inject({ provider, match, respond: { status: 429, retryAfter: 10 } });
    expect(await list()).toMatchObject({ status: 'failed', failure: { reason: 'rate_limited', retryAt: '2026-12-02T01:00:00.000Z' } });

    if (provider === 'tactiq') {
      twin.inject({ provider, match: 'tool:get_transcript', respond: { mcpToolError: 'access_required' } });
      expect(await transcript()).toMatchObject({ status: 'unavailable', failure: { reason: 'access_required', access: { cause: 'plan' } } });
    }

    // An expired access token refreshes through the SDK's OAuth discovery path.
    const oldAccess = (await credentials.read(connection.connectionId))?.tokens?.access_token;
    twin.advanceClock(3600_000);
    expect(await list()).toMatchObject({ status: 'ok', meetings: [{ externalId: 'fixture-meeting' }] });
    expect((await credentials.read(connection.connectionId))?.tokens?.access_token).not.toBe(oldAccess);

    twin.control.meetings.revokeTokens(provider, 'fixture-user');
    expect(await list()).toMatchObject({ status: 'failed', failure: { reason: 'reauth_required' } });
    await reissue();
    expect(await list()).toMatchObject({ status: 'ok', meetings: [{ externalId: 'fixture-meeting' }] });
    expect(await transcript()).toMatchObject({ status: 'complete' });
  } finally {
    guard.mockRestore();
    await twin.close();
  }
});
