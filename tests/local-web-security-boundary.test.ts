import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  assertSameOrigin,
  isLoopbackHost,
  readBoundedBody,
  readJsonObjectBody,
  tokenMatches,
} from '../src/local-web-security.js';

function request(headers: IncomingHttpHeaders, chunks: (string | Buffer)[] = [], localPort = 3000) {
  return Object.assign(Readable.from(chunks), { headers, socket: { localPort } }) as IncomingMessage;
}

describe('tokenMatches', () => {
  it('accepts only an exact string match', () => {
    expect(tokenMatches('demo', 'demo')).toBe(true);
    expect(tokenMatches('demo', 'Demo')).toBe(false);
    expect(tokenMatches('demo', 'dem')).toBe(false);
    expect(tokenMatches('demo', 'demo!')).toBe(false);
    expect(tokenMatches('demo', undefined)).toBe(false);
    expect(tokenMatches('demo', ['demo'])).toBe(false);
  });
});

describe('assertSameOrigin', () => {
  const host = 'localhost:3000';

  it('allows a matching host and port or an absent Origin', () => {
    expect(() => assertSameOrigin(request({ host, origin: 'http://localhost:3000' }))).not.toThrow();
    expect(() => assertSameOrigin(request({ host }))).not.toThrow();
  });

  it.each(['http://example.test:3000', 'http://localhost:3001', 'invalid'])('rejects Origin %s', (origin) => {
    expect(() => assertSameOrigin(request({ host, origin }))).toThrow(
      expect.objectContaining({ statusCode: 403, code: 'cross_origin_rejected' }),
    );
  });
});

describe('readBoundedBody', () => {
  it('accepts exactly the byte limit across string and buffer chunks', async () => {
    await expect(readBoundedBody(request({}, ['雲', Buffer.from('!')]), 4)).resolves.toEqual(Buffer.from('雲!'));
  });

  it('rejects one byte over the cumulative limit', async () => {
    await expect(readBoundedBody(request({}, ['雲', Buffer.from('!')]), 3)).rejects.toMatchObject({
      statusCode: 413, code: 'payload_too_large',
    });
  });
});

describe('readJsonObjectBody', () => {
  const headers = { 'content-type': 'application/json; charset=utf-8' };
  const body = '{"name":"雲"}';
  const bytes = Buffer.byteLength(body);

  it('accepts an object at the byte limit', async () => {
    await expect(readJsonObjectBody(request(headers, [body]), bytes)).resolves.toEqual({ name: '雲' });
  });

  it('rejects an object one byte over the limit', async () => {
    await expect(readJsonObjectBody(request(headers, [body]), bytes - 1)).rejects.toMatchObject({
      statusCode: 413, code: 'payload_too_large',
    });
  });

  it.each(['{', 'null', '[]', '"text"', '42', 'false'])('rejects invalid or non-object JSON %s', async (input) => {
    await expect(readJsonObjectBody(request(headers, [input]), 64)).rejects.toMatchObject({
      statusCode: 400, code: 'invalid_json',
    });
  });
});

describe('isLoopbackHost', () => {
  it.each(['localhost:3000', '127.0.0.1:3000', '[::1]:3000'])('accepts %s on the local port', (host) => {
    expect(isLoopbackHost(request({ host }))).toBe(true);
  });

  it.each(['example.test:3000', 'localhost:3001', 'localhost', undefined])('rejects Host %s on port 3000', (host) => {
    expect(isLoopbackHost(request({ host }))).toBe(false);
  });

  it('accepts an omitted port on port 80', () => {
    expect(isLoopbackHost(request({ host: 'localhost' }, [], 80))).toBe(true);
  });
});
