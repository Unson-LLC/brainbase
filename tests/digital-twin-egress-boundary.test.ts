import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTwinFetch, TwinEgressError } from '../src/testing/digital-twin/egress.js';

// The Twin origin is a fixed loopback address. The global fetch is replaced by a spy that answers
// locally, so no request in this file ever leaves the process.
const TWIN = 'http://127.0.0.1:4010';

type Forwarded = { request: Request; init: RequestInit | undefined };

function captureTransport() {
  const calls: Forwarded[] = [];
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    calls.push({ request: input as Request, init });
    return new Response('ok', { status: 200 });
  });
  return { calls, spy };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createTwinFetch: allowed origins are forwarded to the Twin', () => {
  const cases: Array<[string, string]> = [
    ['https://slack.com/api/chat.postMessage', `${TWIN}/slack/api/chat.postMessage`],
    ['https://oauth2.googleapis.com/token', `${TWIN}/google/oauth2/token`],
    ['https://openidconnect.googleapis.com/v1/userinfo', `${TWIN}/google/openid/v1/userinfo`],
    ['https://gmail.googleapis.com/gmail/v1/users/me/messages', `${TWIN}/google/gmail/gmail/v1/users/me/messages`],
    ['https://docs.googleapis.com/v1/documents/doc-1', `${TWIN}/google/docs/v1/documents/doc-1`],
    ['https://www.googleapis.com/drive/v3/files', `${TWIN}/google/www/drive/v3/files`],
    ['https://api.workos.com/user_management/users', `${TWIN}/user_management/users`],
  ];

  it.each(cases)('rewrites %s to %s', async (source, target) => {
    const { calls } = captureTransport();
    const response = await createTwinFetch(TWIN)(source);
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].request.url).toBe(target);
    expect(calls[0].init).toEqual({ redirect: 'manual' });
  });

  it('keeps the query string and drops the fragment', async () => {
    const { calls } = captureTransport();
    await createTwinFetch(TWIN)('https://slack.com/api/auth.test?a=1&b=two#frag');
    expect(calls[0].request.url).toBe(`${TWIN}/slack/api/auth.test?a=1&b=two`);
  });

  it('treats the default port and upper-case hosts as the same origin', async () => {
    const { calls } = captureTransport();
    const twinFetch = createTwinFetch(TWIN);
    await twinFetch('https://slack.com:443/api/x');
    await twinFetch('https://SLACK.COM/api/y');
    expect(calls.map((call) => call.request.url)).toEqual([`${TWIN}/slack/api/x`, `${TWIN}/slack/api/y`]);
  });

  it('sends meeting sources at the root to /mcp and keeps other paths', async () => {
    const { calls } = captureTransport();
    const twinFetch = createTwinFetch(TWIN);
    await twinFetch('https://mcp.tactiq.io');
    await twinFetch('https://mcp.plaud.ai/');
    await twinFetch('https://mcp.tactiq.io/sse');
    await twinFetch('https://mcp.plaud.ai/mcp?x=1');
    expect(calls.map((call) => call.request.url)).toEqual([
      `${TWIN}/tactiq/mcp`,
      `${TWIN}/plaud/mcp`,
      `${TWIN}/tactiq/sse`,
      `${TWIN}/plaud/mcp?x=1`,
    ]);
  });

  it('does not rewrite the root path for non-meeting origins', async () => {
    const { calls } = captureTransport();
    await createTwinFetch(TWIN)('https://slack.com');
    expect(calls[0].request.url).toBe(`${TWIN}/slack/`);
  });
});

describe('createTwinFetch: input forms', () => {
  it('accepts a URL object', async () => {
    const { calls } = captureTransport();
    await createTwinFetch(TWIN)(new URL('https://slack.com/api/users.list?limit=2'));
    expect(calls[0].request.url).toBe(`${TWIN}/slack/api/users.list?limit=2`);
  });

  it('keeps method, headers and body from a Request input', async () => {
    const { calls } = captureTransport();
    const input = new Request('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer fixture' },
      body: JSON.stringify({ channel: 'C1', text: 'hi' }),
    });
    await createTwinFetch(TWIN)(input);
    const forwarded = calls[0].request;
    expect(forwarded.url).toBe(`${TWIN}/slack/api/chat.postMessage`);
    expect(forwarded.method).toBe('POST');
    expect(forwarded.headers.get('content-type')).toBe('application/json');
    expect(forwarded.headers.get('authorization')).toBe('Bearer fixture');
    expect(await forwarded.json()).toEqual({ channel: 'C1', text: 'hi' });
  });

  it('applies init over a string input', async () => {
    const { calls } = captureTransport();
    await createTwinFetch(TWIN)('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'x-test': '1' },
      body: 'grant_type=refresh_token',
    });
    const forwarded = calls[0].request;
    expect(forwarded.method).toBe('POST');
    expect(forwarded.headers.get('x-test')).toBe('1');
    expect(await forwarded.text()).toBe('grant_type=refresh_token');
  });

  it('lets init override the method of a Request input', async () => {
    const { calls } = captureTransport();
    await createTwinFetch(TWIN)(new Request('https://slack.com/api/x', { method: 'GET' }), { method: 'DELETE' });
    expect(calls[0].request.method).toBe('DELETE');
  });

  it('always forwards with redirect manual even when the caller asks to follow', async () => {
    const { calls } = captureTransport();
    await createTwinFetch(TWIN)('https://slack.com/api/x', { redirect: 'follow' });
    expect(calls[0].init).toEqual({ redirect: 'manual' });
  });
});

describe('createTwinFetch: blocked egress', () => {
  const blocked: Array<[string, string]> = [
    ['http://slack.com/api/x', 'http://slack.com'],
    ['https://sub.slack.com/api/x', 'https://sub.slack.com'],
    ['https://slack.com:444/api/x', 'https://slack.com:444'],
    ['https://slack.com.evil.invalid/api/x', 'https://slack.com.evil.invalid'],
    ['https://googleapis.com/x', 'https://googleapis.com'],
    ['https://storage.googleapis.com/x', 'https://storage.googleapis.com'],
    ['https://tactiq.io/mcp', 'https://tactiq.io'],
    ['https://api.workos.com:8443/x', 'https://api.workos.com:8443'],
    ['https://other.invalid/', 'https://other.invalid'],
    ['http://127.0.0.1:4010/slack/api/x', 'http://127.0.0.1:4010'],
  ];

  it.each(blocked)('rejects %s without calling fetch', async (url, origin) => {
    const { spy } = captureTransport();
    const error = await createTwinFetch(TWIN)(url).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TwinEgressError);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe('TwinEgressError');
    expect((error as Error).message).toBe(`Digital Twin has no route for ${origin}`);
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects allowed origins that carry credentials in the URL', async () => {
    const { spy } = captureTransport();
    const twinFetch = createTwinFetch(TWIN);
    for (const url of ['https://user@slack.com/api/x', 'https://user:pass@slack.com/api/x', 'https://:pass@api.workos.com/x']) {
      await expect(twinFetch(url)).rejects.toBeInstanceOf(TwinEgressError);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects blocked Request and URL inputs the same way', async () => {
    const { spy } = captureTransport();
    const twinFetch = createTwinFetch(TWIN);
    await expect(twinFetch(new Request('https://other.invalid/x'))).rejects.toBeInstanceOf(TwinEgressError);
    await expect(twinFetch(new URL('https://other.invalid/x'))).rejects.toBeInstanceOf(TwinEgressError);
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects non-http schemes', async () => {
    const { spy } = captureTransport();
    const twinFetch = createTwinFetch(TWIN);
    for (const url of ['file:///etc/hosts', 'data:text/plain,hi']) {
      await expect(twinFetch(url)).rejects.toBeInstanceOf(TwinEgressError);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('fails on a relative URL before reaching fetch', async () => {
    const { spy } = captureTransport();
    await expect(createTwinFetch(TWIN)('/api/x')).rejects.toBeInstanceOf(TypeError);
    expect(spy).not.toHaveBeenCalled();
  });
});
