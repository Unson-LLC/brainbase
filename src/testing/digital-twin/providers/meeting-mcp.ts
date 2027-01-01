import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { bearer, field, json, page, readBody, record } from '../http.js';
import type { Body } from '../http.js';
import type { FaultResponse, MeetingProvider, MeetingUserSeed, TwinState } from '../state.js';

const tools = {
  tactiq: ['list_recent_meetings', 'get_meeting', 'get_transcript', 'search_meetings', 'get_access_options'],
  plaud: ['list_files', 'get_transcript', 'get_note'],
} as const;

function issueAccess(state: TwinState, refresh: string) {
  const access_token = state.next('meeting-access');
  state.meetingAccess.set(access_token, { refresh, expiresAt: state.now + 3600_000 });
  return { access_token, refresh_token: refresh, expires_in: 3600, token_type: 'Bearer' as const };
}

export function issueMeetingTokens(state: TwinState, provider: MeetingProvider, user: string, clientId?: string) {
  if (!state.seed[provider]?.users.some(item => item.id === user)) throw new Error('Unknown Twin meeting user');
  if (clientId && state.meetingClients.get(clientId)?.provider !== provider) throw new Error('Unknown Twin meeting client');
  const refresh = state.next('meeting-refresh');
  state.meetingGrants.set(refresh, { provider, user, active: true, clientId });
  return issueAccess(state, refresh);
}

export function authorizeMeeting(
  state: TwinState, provider: MeetingProvider, user: string, clientId: string, redirectUri: string, challenge: string,
) {
  const client = state.meetingClients.get(clientId);
  if (client?.provider !== provider || !client.redirectUris.includes(redirectUri)
    || !state.seed[provider]?.users.some(item => item.id === user) || !/^[\w-]{43}$/.test(challenge)) {
    throw new Error('Invalid Twin meeting authorization');
  }
  const code = state.next('meeting-code');
  state.meetingCodes.set(code, { provider, user, clientId, redirectUri, challenge });
  return code;
}

function toolContent(value: unknown, isError = false) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], ...(isError ? { isError } : {}) };
}

function runTool(provider: MeetingProvider, user: MeetingUserSeed, name: string, args: Body, defaultTactiqLimit: number, fault?: FaultResponse) {
  if (fault && 'mcpToolError' in fault) return toolContent({ error: fault.mcpToolError }, true);
  if (name === 'get_access_options') {
    return toolContent({ access: { action: 'upgrade_plan', title: 'Upgrade plan', message: 'Enable transcript access' } });
  }
  const listing = name === 'list_recent_meetings' || name === 'search_meetings' || name === 'list_files';
  if (listing) {
    const source = provider === 'plaud' ? user.files ?? [] : user.meetings ?? [];
    const from = field(args, provider === 'plaud' ? 'date_from' : 'dateFrom');
    const to = field(args, provider === 'plaud' ? 'date_to' : 'dateTo');
    const query = field(args, 'query').toLowerCase();
    const items = source.filter(item => {
      const time = provider === 'plaud' ? item.startedAt.slice(0, 10) : item.startedAt;
      return (provider === 'plaud'
        ? (!from || time >= from) && (!to || time <= to)
        : (!from || Date.parse(time) >= Date.parse(from)) && (!to || Date.parse(time) <= Date.parse(to)))
        && item.title.toLowerCase().includes(query);
    });
    const selected = fault && 'emptyList' in fault ? [] : items;
    const result = fault && 'duplicateIds' in fault ? selected.flatMap(item => [item, item]) : selected;
    if (provider === 'plaud') {
      const size = Number(args.page_size ?? 50);
      const offset = (Number(args.page ?? 1) - 1) * size;
      const files = page(result, String(offset), String(size)).items;
      return toolContent({ files: files.map(item => ({ id: item.id, name: item.title, start_at: item.startedAt })) });
    }
    const meetings = page(result, '', String(args.limit ?? defaultTactiqLimit)).items
      .map(item => ({ id: item.id, title: item.title, createdAt: item.startedAt }));
    return toolContent(name === 'search_meetings' ? { results: meetings } : { meetings });
  }
  const id = field(args, provider === 'plaud' ? 'file_id' : 'meetingId') || field(args, 'meeting_id');
  const item = (provider === 'plaud' ? user.files : user.meetings)?.find(item => item.id === id);
  if (!item) return toolContent({ error: 'not_found' }, true);
  if (user.access_required) return toolContent({ error: 'access_required' }, true);
  const transcript = Object.hasOwn(user.transcripts ?? {}, id) ? user.transcripts![id] : [];
  const note = Object.hasOwn(user.notes ?? {}, id) ? user.notes![id] : '';
  if (name === 'get_meeting') {
    return toolContent({ id, title: item.title, createdAt: item.startedAt, detailedSummary: note });
  }
  if (name === 'get_note') return toolContent({ data_content: note });
  if (provider === 'plaud') {
    const { items, next } = page(transcript, field(args, 'cursor'), String(args.limit ?? 200));
    return toolContent({ total: transcript.length, next_cursor: next || null,
      segments: items.map(entry => ({ speaker: entry.speaker, content: entry.text, start_time: entry.startMs, end_time: entry.endMs })) });
  }
  const current = Number(args.page ?? 1);
  const entries = page(transcript, String((current - 1) * 100), '100');
  return toolContent({
    entries: entries.items.map(entry => ({ speaker: entry.speaker, text: entry.text,
      startSeconds: entry.startMs === undefined ? null : entry.startMs / 1000,
      endSeconds: entry.endMs === undefined ? null : entry.endMs / 1000 })),
    hasMore: Boolean(entries.next), totalPages: Math.max(1, Math.ceil(transcript.length / 100)),
  });
}

export async function handleMeeting(
  state: TwinState, provider: MeetingProvider, origin: string, url: URL, req: IncomingMessage, res: ServerResponse,
  defaultTactiqLimit = 50,
) {
  const issuer = `${origin}/${provider}`;
  const resource = `${issuer}/mcp`;
  const resourceMetadata = `${origin}/.well-known/oauth-protected-resource/${provider}/mcp`;
  const unauthorized = () => json(res, { error: 'invalid_token' }, 401, {
    'www-authenticate': `Bearer error="invalid_token", resource_metadata="${resourceMetadata}"`,
  });
  const path = url.pathname;
  if (req.method === 'GET' && (path === `/.well-known/oauth-protected-resource/${provider}/mcp`
    || path === `/${provider}/.well-known/oauth-protected-resource`)) {
    return json(res, { resource, authorization_servers: [issuer], bearer_methods_supported: ['header'] });
  }
  if (req.method === 'GET' && (path === `/.well-known/oauth-authorization-server/${provider}`
    || path === `/${provider}/.well-known/oauth-authorization-server`)) {
    return json(res, { issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
      registration_endpoint: `${issuer}/register`, response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'] });
  }
  if (req.method === 'POST' && path === `/${provider}/register`) {
    const body = await readBody(req);
    if (!Array.isArray(body.redirect_uris) || !body.redirect_uris.every(uri => typeof uri === 'string')) {
      return json(res, { error: 'invalid_client_metadata' }, 400);
    }
    const client_id = state.next('meeting-client');
    state.meetingClients.set(client_id, { provider, redirectUris: body.redirect_uris });
    return json(res, { client_id, redirect_uris: body.redirect_uris, token_endpoint_auth_method: 'none' }, 201);
  }
  if (req.method === 'POST' && path === `/${provider}/token`) {
    const body = await readBody(req);
    record(state, provider, 'token', req);
    const clientId = field(body, 'client_id');
    if (field(body, 'grant_type') === 'authorization_code') {
      const code = field(body, 'code');
      const grant = state.meetingCodes.get(code);
      const challenge = createHash('sha256').update(field(body, 'code_verifier')).digest('base64url');
      if (state.meetingClients.get(clientId)?.provider !== provider
        || grant?.provider !== provider || grant.clientId !== clientId || grant.redirectUri !== field(body, 'redirect_uri')
        || grant.challenge !== challenge) return json(res, { error: 'invalid_grant' }, 400);
      state.meetingCodes.delete(code);
      return json(res, issueMeetingTokens(state, provider, grant.user, clientId));
    }
    if (field(body, 'grant_type') !== 'refresh_token') return json(res, { error: 'unsupported_grant_type' }, 400);
    const refresh = field(body, 'refresh_token');
    const grant = state.meetingGrants.get(refresh);
    if (!grant?.active || grant.provider !== provider || (grant.clientId && grant.clientId !== clientId)) {
      return json(res, { error: 'invalid_grant' }, 400);
    }
    return json(res, issueAccess(state, refresh));
  }
  if (path !== `/${provider}/mcp`) return json(res, { error: 'not_found' }, 404);
  const token = state.meetingAccess.get(bearer(req));
  const grant = token && state.meetingGrants.get(token.refresh);
  const user = grant?.active && grant.provider === provider && token!.expiresAt > state.now
    ? state.seed[provider]?.users.find(item => item.id === grant.user) : undefined;
  if (!user) {
    record(state, provider, 'mcp', req);
    return unauthorized();
  }
  const body = await readBody(req);
  const toolParams = body.params && typeof body.params === 'object' ? body.params as Body : {};
  const name = field(toolParams, 'name');
  const supported = (tools[provider] as readonly string[]).includes(name);
  const operation = body.method === 'tools/call' && supported ? `tool:${name}`
    : ['initialize', 'tools/list', 'notifications/initialized'].find(method => method === body.method) ?? 'mcp';
  record(state, provider, operation, req);
  const fault = state.takeFault(provider, operation);
  if (fault && 'status' in fault) {
    if (fault.status === 401) return unauthorized();
    const headers = fault.status === 429 ? { 'retry-after': String(fault.retryAfter) } : undefined;
    return json(res, { error: fault.status === 429 ? 'rate_limited' : 'provider_error', status: fault.status }, fault.status, headers);
  }

  const server = new Server({ name: `twin-${provider}`, version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools[provider].map(name => ({ name, inputSchema: { type: 'object' as const } })),
  }));
  server.setRequestHandler(CallToolRequestSchema, ({ params }) => supported
    ? runTool(provider, user, params.name, params.arguments ?? {}, defaultTactiqLimit, fault)
    : toolContent({ error: 'unknown_tool' }, true));
  const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
  res.once('close', () => { void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.method === 'POST' ? body : undefined);
}
