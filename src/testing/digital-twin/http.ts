import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TwinProvider, TwinState } from './state.js';

export type Body = Record<string, unknown>;

export async function readBody(request: IncomingMessage): Promise<Body> {
  if (request.method !== 'POST' && request.method !== 'PUT' && request.method !== 'PATCH') return {};
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new RangeError('Twin request body too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  if (request.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  const result: unknown = JSON.parse(text);
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new TypeError('Expected JSON object');
  return result as Body;
}

export function json(response: ServerResponse, body: unknown, status = 200, headers: Record<string, string> = {}) {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify(body));
}

export function field(body: Body, key: string): string {
  const value = body[key];
  return typeof value === 'string' ? value : '';
}

export function bearer(request: IncomingMessage) {
  return /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1] ?? '';
}

export function record(state: TwinState, provider: TwinProvider, operation: string, request: IncomingMessage) {
  // Store only route labels and HTTP verbs. Payloads, URLs and credential values are omitted.
  state.requests.push({
    provider, operation, method: request.method ?? '',
    ...(request.headers.authorization ? { authorization: '[redacted]' as const } : {}),
  });
}

export function page<T>(items: T[], cursor: string, limit: string, fallback = 50) {
  const start = Number(cursor) || 0;
  const size = Number(limit) || fallback;
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(size) || size < 1) {
    throw new RangeError('Invalid pagination');
  }
  const end = start + size;
  return { items: items.slice(start, end), next: end < items.length ? String(end) : '' };
}
