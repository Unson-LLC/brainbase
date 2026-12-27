import { describe, expect, it } from 'vitest';
import {
  listMeetings,
  probeTranscript,
  readProviderSummary,
  readTranscript,
  createTactiqTranscriptBudget,
  type MeetingSourceCallTool,
} from '../src/meeting-source-reader.js';

// Boundary between "the source could not be read" and "the source was read and
// had nothing in it". Only branches that tests/meeting-source-reader.test.ts
// does not already exercise are covered here. All dependencies are in-memory.

type Call = { name: string; args: Record<string, unknown> };

const textResult = (payload: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(payload) }] });
const errorResult = (text: string) => ({ isError: true, content: [{ type: 'text', text }] });

function recorder(handler: (call: Call) => unknown): { callTool: MeetingSourceCallTool; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    callTool: async (name, args) => {
      const call = { name, args };
      calls.push(call);
      return handler(call);
    },
  };
}

const WINDOW = { since: '2026-09-01T00:00:00.000Z', until: '2026-09-02T00:00:00.000Z' };
const FIXED_NOW = () => new Date('2026-09-01T12:00:00.000Z');

describe('meeting source reader boundary: listing meetings', () => {
  it('Plaud: a failure on a later page fails the whole list instead of returning the pages read so far', async () => {
    const { callTool, calls } = recorder(({ args }) => (Number(args.page) === 1
      ? textResult({ data: Array.from({ length: 2 }, (_, i) => ({ id: `f-${i}`, start_at: '2026-09-01T10:00:00Z' })) })
      : errorResult('upstream exploded')));

    const result = await listMeetings({ provider: 'plaud', callTool, ...WINDOW, plaudPageSize: 2, now: FIXED_NOW });

    expect(calls.map((call) => call.args.page)).toEqual([1, 2]);
    expect(result).toEqual({
      status: 'failed',
      failure: { reason: 'provider_error', scope: 'connection', message: 'upstream exploded', retryAt: null },
    });
  });

  it('Plaud: meetings that are all outside the window give an empty, complete list (read succeeded)', async () => {
    const { callTool } = recorder(() => textResult({ files: [
      { id: 'before', start_at: '2026-08-30T10:00:00Z' },
      { id: 'after', start_at: '2026-09-03T10:00:00Z' },
    ] }));

    const result = await listMeetings({ provider: 'plaud', callTool, ...WINDOW });

    expect(result).toEqual({ status: 'ok', meetings: [], complete: true, incompleteWindows: [] });
  });

  it('Plaud: a thrown 401 is a reauth failure, not an empty list', async () => {
    const callTool: MeetingSourceCallTool = async () => { throw new Error('HTTP 401 from provider'); };
    const result = await listMeetings({ provider: 'plaud', callTool, ...WINDOW });
    expect(result).toEqual({
      status: 'failed',
      failure: { reason: 'reauth_required', scope: 'connection', message: 'HTTP 401 from provider', retryAt: null },
    });
  });

  it('Tactiq: an empty result set is ok and complete', async () => {
    const { callTool, calls } = recorder(() => ({ structuredContent: { results: [] } }));
    const result = await listMeetings({ provider: 'tactiq', callTool, ...WINDOW });
    expect(calls).toHaveLength(1);
    expect(result).toEqual({ status: 'ok', meetings: [], complete: true, incompleteWindows: [] });
  });

  it('Tactiq: an isError search is a connection failure, not an empty list', async () => {
    const { callTool } = recorder(() => errorResult('search_meetings is unavailable'));
    const result = await listMeetings({ provider: 'tactiq', callTool, ...WINDOW, now: FIXED_NOW });
    expect(result).toEqual({
      status: 'failed',
      failure: { reason: 'provider_error', scope: 'connection', message: 'search_meetings is unavailable', retryAt: null },
    });
  });

  it('Tactiq: a 429 is rate_limited with a retry one hour after now', async () => {
    const callTool: MeetingSourceCallTool = async () => { throw new Error('429 Too Many Requests'); };
    const result = await listMeetings({ provider: 'tactiq', callTool, ...WINDOW, now: FIXED_NOW });
    expect(result).toEqual({
      status: 'failed',
      failure: { reason: 'rate_limited', scope: 'connection', message: '429 Too Many Requests', retryAt: '2026-09-01T13:00:00.000Z' },
    });
  });

  it('rejects an inverted window before calling the provider', async () => {
    const { callTool, calls } = recorder(() => textResult({ data: [] }));
    await expect(listMeetings({ provider: 'plaud', callTool, since: WINDOW.until, until: WINDOW.since }))
      .rejects.toThrow(RangeError);
    expect(calls).toHaveLength(0);
  });
});

describe('meeting source reader boundary: reading transcripts', () => {
  it('Plaud: a page without a segments array is a provider_error, not an empty (not_ready) transcript', async () => {
    const { callTool } = recorder(() => textResult({ total: 0, next_cursor: null }));
    const result = await readTranscript({ provider: 'plaud', callTool, meetingId: 'file-1' });
    expect(result).toEqual({
      status: 'unavailable',
      failure: { reason: 'provider_error', scope: 'meeting', message: 'Plaud get_transcript returned no segments', retryAt: null },
    });
  });

  it('Plaud: segments that are all blank are not_ready', async () => {
    const { callTool } = recorder(() => textResult({ total: 2, next_cursor: null, segments: [{ content: '  ' }, { content: '\n\t' }] }));
    const result = await readTranscript({ provider: 'plaud', callTool, meetingId: 'file-1' });
    expect(result).toEqual({
      status: 'unavailable',
      failure: { reason: 'not_ready', scope: 'meeting', message: 'The transcript has no utterances yet', retryAt: null },
    });
  });

  it('Plaud: a repeated cursor is incomplete, not a complete transcript of what was read', async () => {
    const { callTool, calls } = recorder(() => textResult({ next_cursor: 'same', segments: [{ speaker: 'A', content: 'hello' }] }));
    const result = await readTranscript({ provider: 'plaud', callTool, meetingId: 'file-1' });
    expect(calls).toHaveLength(2);
    expect(result).toEqual({
      status: 'unavailable',
      failure: { reason: 'incomplete', scope: 'meeting', message: 'Plaud returned the same cursor twice', retryAt: null },
    });
  });

  it('Tactiq: a page without an entries array is a provider_error', async () => {
    const { callTool } = recorder(() => ({ structuredContent: { page: 1, hasMore: false } }));
    const result = await readTranscript({ provider: 'tactiq', callTool, meetingId: 'm-1' });
    expect(result).toEqual({
      status: 'unavailable',
      failure: { reason: 'provider_error', scope: 'meeting', message: 'Tactiq get_transcript returned no entries', retryAt: null },
    });
  });

  it('Tactiq: an empty entries array is not_ready', async () => {
    const { callTool } = recorder(() => ({ structuredContent: { page: 1, totalPages: 1, hasMore: false, entries: [] } }));
    const result = await readTranscript({ provider: 'tactiq', callTool, meetingId: 'm-1' });
    expect(result).toMatchObject({ status: 'unavailable', failure: { reason: 'not_ready', scope: 'meeting' } });
  });

  it('Tactiq: access_required with failing get_access_options falls back to an unknown connection-wide cause', async () => {
    const { callTool, calls } = recorder(({ name }) => (name === 'get_access_options'
      ? errorResult('get_access_options failed')
      : errorResult(JSON.stringify({ error: 'access_required' }))));
    const result = await readTranscript({ provider: 'tactiq', callTool, meetingId: 'm-1' });
    expect(calls.map((call) => call.name)).toEqual(['get_transcript', 'get_access_options']);
    expect(result).toMatchObject({
      status: 'unavailable',
      failure: {
        reason: 'access_required',
        scope: 'connection',
        retryAt: null,
        access: { action: null, title: null, message: null, url: null, cause: 'unknown' },
      },
    });
  });
});

describe('meeting source reader boundary: provider summaries', () => {
  it('Plaud: a failed get_note is unavailable, while a blank note is an empty summary', async () => {
    const failed = await readProviderSummary({
      provider: 'plaud', callTool: async () => errorResult('note service down'), meetingId: 'file-1',
    });
    expect(failed).toEqual({
      status: 'unavailable',
      failure: { reason: 'provider_error', scope: 'meeting', message: 'note service down', retryAt: null },
    });

    const blank = await readProviderSummary({
      provider: 'plaud', callTool: async () => textResult([{ data_content: '  \n\n ' }]), meetingId: 'file-1',
    });
    expect(blank).toEqual({ status: 'ok', state: 'empty', summary: null, jobId: null });
  });

  it('Tactiq: a thrown timeout is unavailable, not an empty summary', async () => {
    const callTool: MeetingSourceCallTool = async () => { throw new Error('Request timed out'); };
    const result = await readProviderSummary({ provider: 'tactiq', callTool, meetingId: 'm-1' });
    expect(result).toEqual({
      status: 'unavailable',
      failure: { reason: 'timeout', scope: 'meeting', message: 'Request timed out', retryAt: null },
    });
  });

  it('Tactiq: a ready summary with blank content and a non-ready status are both empty', async () => {
    const blankReady = recorder(() => ({ structuredContent: { detailedSummary: { status: 'ready', content: { markdown: '   ' } } } }));
    expect(await readProviderSummary({ provider: 'tactiq', callTool: blankReady.callTool, meetingId: 'm-1' }))
      .toEqual({ status: 'ok', state: 'empty', summary: null, jobId: null });

    const failedStatus = recorder(() => ({ structuredContent: { detailedSummary: { status: 'failed', content: { markdown: 'stale' } } } }));
    expect(await readProviderSummary({ provider: 'tactiq', callTool: failedStatus.callTool, meetingId: 'm-1' }))
      .toEqual({ status: 'ok', state: 'empty', summary: null, jobId: null });
  });
});

describe('meeting source reader boundary: transcript probe', () => {
  it('Plaud: an empty first page is readable with zero segments, a missing segments array is a failure', async () => {
    const empty = recorder(() => textResult({ segments: [] }));
    expect(await probeTranscript({ provider: 'plaud', callTool: empty.callTool, meetingId: 'file-1' }))
      .toEqual({ status: 'readable', segmentCount: 0 });
    expect(empty.calls[0]).toEqual({ name: 'get_transcript', args: { file_id: 'file-1', block: 'transaction', limit: 10 } });

    const missing = recorder(() => textResult({}));
    expect(await probeTranscript({ provider: 'plaud', callTool: missing.callTool, meetingId: 'file-1' })).toEqual({
      status: 'unavailable',
      failure: { reason: 'provider_error', scope: 'meeting', message: 'Plaud get_transcript returned no segments', retryAt: null },
    });
  });

  it('Tactiq: reads only page 1, and an exhausted budget fails without calling the provider', async () => {
    const ok = recorder(() => ({ structuredContent: { page: 1, hasMore: true, entries: [{ text: 'a' }, { text: 'b' }] } }));
    expect(await probeTranscript({ provider: 'tactiq', callTool: ok.callTool, meetingId: 'm-1' }))
      .toEqual({ status: 'readable', segmentCount: 2 });
    expect(ok.calls).toEqual([{ name: 'get_transcript', args: { meetingId: 'm-1', page: 1 } }]);

    const now = () => new Date('2026-09-01T09:30:00.000Z');
    const budget = createTactiqTranscriptBudget({ limit: 1, reads: [{ meetingId: 'other', readAt: '2026-09-01T09:00:00.000Z' }] });
    const blocked = recorder(() => { throw new Error('must not be called'); });
    expect(await probeTranscript({ provider: 'tactiq', callTool: blocked.callTool, meetingId: 'm-2', budget, now })).toEqual({
      status: 'unavailable',
      failure: {
        reason: 'rate_limited',
        scope: 'connection',
        message: 'Tactiq transcript read limit reached for this hour',
        retryAt: '2026-09-01T10:00:00.000Z',
      },
    });
    expect(blocked.calls).toHaveLength(0);
  });
});
