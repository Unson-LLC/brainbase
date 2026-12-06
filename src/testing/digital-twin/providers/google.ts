import type { IncomingMessage, ServerResponse } from 'node:http';
import { bearer, field, json, page, readBody, record } from '../http.js';
import type { GoogleAuthorization, TwinState } from '../state.js';

const routes = [
  ['GET', /^\/google\/openid\/v1\/userinfo$/, 'userinfo'],
  ['POST', /^\/google\/gmail\/gmail\/v1\/users\/([^/]+)\/drafts$/, 'drafts.create'],
  ['GET', /^\/google\/gmail\/gmail\/v1\/users\/([^/]+)\/messages$/, 'messages.list'],
  ['GET', /^\/google\/gmail\/gmail\/v1\/users\/([^/]+)\/messages\/([^/]+)$/, 'messages.get'],
  ['GET', /^\/google\/www\/drive\/v3\/files$/, 'files.list'],
  ['GET', /^\/google\/www\/drive\/v3\/files\/([^/]+)\/export$/, 'files.export'],
  ['GET', /^\/google\/docs\/v1\/documents\/([^/]+)$/, 'documents.get'],
  ['GET', /^\/google\/www\/calendar\/v3\/calendars\/([^/]+)\/events$/, 'events.list'],
  ['POST', /^\/google\/www\/calendar\/v3\/calendars\/([^/]+)\/events$/, 'events.insert'],
  ['GET', /^\/google\/www\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/, 'events.get'],
  ['PATCH', /^\/google\/www\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/, 'events.patch'],
  ['GET', /^\/google\/www\/calendar\/v3\/users\/me\/calendarList$/, 'calendarList.list'],
] as const;

export function authorizeGoogle(state: TwinState, authorization: GoogleAuthorization) {
  if (!state.seed.google?.clients.some(client => client.id === authorization.clientId)
    || !state.seed.google.accounts.some(account => account.email === authorization.email)) {
    throw new Error('Unknown Twin Google client or account');
  }
  const code = state.next('google-code');
  state.googleCodes.set(code, structuredClone(authorization));
  return code;
}

const expiresIn = 3600;

function eventTime(event: Record<string, unknown>, key: 'start' | 'end') {
  const value = event[key] as { dateTime?: string; date?: string } | undefined;
  return Date.parse(value?.dateTime ?? value?.date ?? '');
}

function privatePropertiesMatch(event: Record<string, unknown>, filters: string[]) {
  const properties = event.extendedProperties as { private?: Record<string, string> } | undefined;
  return filters.every(filter => {
    const [key, ...parts] = filter.split('=');
    return parts.length > 0 && Object.hasOwn(properties?.private ?? {}, key)
      && properties?.private?.[key] === parts.join('=');
  });
}

function access(state: TwinState, refresh: string) {
  const access_token = state.next('google-access');
  state.googleAccess.set(access_token, { refresh, expiresAt: state.now + expiresIn * 1000 });
  return { access_token, token_type: 'Bearer', expires_in: expiresIn };
}

const apiErrorMessages = {
  UNAUTHENTICATED: 'Request had invalid authentication credentials.',
  NOT_FOUND: 'Requested entity was not found.',
  INVALID_ARGUMENT: 'Request contains an invalid argument.',
  RESOURCE_EXHAUSTED: 'Quota exceeded.',
  INTERNAL: 'Internal error encountered.',
  ALREADY_EXISTS: 'Requested entity already exists.',
  FAILED_PRECONDITION: 'Request precondition failed.',
} as const;

export async function handleGoogle(state: TwinState, url: URL, req: IncomingMessage, res: ServerResponse) {
  const error = (code: number, status: keyof typeof apiErrorMessages, headers?: Record<string, string>) =>
    json(res, { error: { code, message: apiErrorMessages[status], status } }, code, headers);
  const missing = () => error(404, 'NOT_FOUND');
  if (url.pathname === '/google/oauth2/token' && req.method === 'POST') {
    const body = await readBody(req);
    const grantType = field(body, 'grant_type');
    const operation = grantType === 'authorization_code' || grantType === 'refresh_token' ? `token:${grantType}` : 'token';
    record(state, 'google', operation, req);
    const fault = state.takeFault('google', operation);
    if (fault && 'status' in fault) {
      return json(res, { error: fault.status === 401 ? 'invalid_client' : 'temporarily_unavailable' }, fault.status,
        fault.status === 429 ? { 'retry-after': String(fault.retryAfter) } : {});
    }
    const client = state.seed.google?.clients.find(item => item.id === field(body, 'client_id'));
    if (!client || client.secret !== field(body, 'client_secret')) return json(res, { error: 'invalid_client' }, 401);
    const invalid = () => json(res, { error: 'invalid_grant' }, 400);
    if (grantType === 'authorization_code') {
      const code = field(body, 'code');
      const grant = state.googleCodes.get(code);
      if (!grant || grant.clientId !== client.id || grant.redirectUri !== field(body, 'redirect_uri')) return invalid();
      state.googleCodes.delete(code);
      const refresh_token = state.next('google-refresh');
      state.googleGrants.set(refresh_token, { ...grant, active: true });
      return json(res, { ...access(state, refresh_token), refresh_token, scope: grant.scopes.join(' ') });
    }
    if (grantType === 'refresh_token') {
      const refresh = field(body, 'refresh_token');
      const grant = state.googleGrants.get(refresh);
      if (!grant?.active || grant.clientId !== client.id) return invalid();
      return json(res, { ...access(state, refresh), scope: grant.scopes.join(' ') });
    }
    return json(res, { error: 'unsupported_grant_type' }, 400);
  }

  for (const [verb, pattern, operation] of routes) {
    const path = pattern.exec(url.pathname);
    if (!path || verb !== req.method) continue;
    record(state, 'google', operation, req);
    const fault = state.takeFault('google', operation);
    if (fault && 'status' in fault) {
      if (fault.status === 429) {
        return error(429, 'RESOURCE_EXHAUSTED', { 'retry-after': String(fault.retryAfter) });
      }
      return error(fault.status, fault.status === 401 ? 'UNAUTHENTICATED' : 'INTERNAL');
    }
    const issued = state.googleAccess.get(bearer(req));
    const grant = issued && state.googleGrants.get(issued.refresh);
    if (!issued || issued.expiresAt <= state.now || !grant?.active) return error(401, 'UNAUTHENTICATED');
    const account = state.seed.google?.accounts.find(item => item.email === grant.email);
    if (!account) return error(401, 'UNAUTHENTICATED');
    const body = await readBody(req);
    if (!grant.active || issued.expiresAt <= state.now) return error(401, 'UNAUTHENTICATED');

    const [, rawId, rawChild] = path;
    const id = decodeURIComponent(rawId ?? '');
    const child = decodeURIComponent(rawChild ?? '');
    const query = (key: string) => url.searchParams.get(key) ?? '';
    const listPage = <T>(items: T[], sizeKey = 'pageSize') => page(items, query('pageToken'), query(sizeKey));
    if (operation.startsWith('messages.') || operation === 'drafts.create') {
      if (id !== 'me' && id !== account.email) return missing();
    }
    switch (operation) {
      case 'userinfo':
        return json(res, { sub: account.sub ?? account.email, email: account.email, email_verified: true, name: account.name });
      case 'drafts.create': {
        const raw = body.message && typeof body.message === 'object' ? field(body.message as Record<string, unknown>, 'raw') : '';
        if (!raw) return error(400, 'INVALID_ARGUMENT');
        const id = state.next('gmail-draft');
        const message = { id: state.next('gmail-message'), threadId: state.next('gmail-thread'), labelIds: ['DRAFT'], raw };
        (account.messages ??= []).push(message);
        const { raw: _raw, ...metadata } = message;
        return json(res, { id, message: metadata });
      }
      case 'messages.list': {
        const matches = (account.messages ?? []).filter(message =>
          url.searchParams.getAll('labelIds').every(label => message.labelIds?.includes(label)));
        const { items, next } = listPage(matches, 'maxResults');
        return json(res, { messages: items.map(({ id, threadId }) => ({ id, threadId })),
          resultSizeEstimate: matches.length, ...(next ? { nextPageToken: next } : {}) });
      }
      case 'messages.get': {
        const message = account.messages?.find(item => item.id === child);
        if (!message) return missing();
        const { raw, ...metadata } = message;
        return json(res, query('format') === 'raw' ? { ...metadata, raw } : metadata);
      }
      case 'files.list': {
        const { items, next } = listPage(account.files ?? []);
        return json(res, { files: items.map(({ id, name, mimeType }) => ({ id, name, mimeType })),
          ...(next ? { nextPageToken: next } : {}) });
      }
      case 'files.export': {
        const file = account.files?.find(item => item.id === id);
        if (!file) return missing();
        const mime = query('mimeType');
        if (!/^[\w.+-]+\/[\w.+-]+$/.test(mime) || !Object.hasOwn(file.exports ?? {}, mime)) {
          return error(400, 'INVALID_ARGUMENT');
        }
        res.writeHead(200, { 'content-type': mime });
        return res.end(file.exports![mime]);
      }
      case 'documents.get':
        return Object.hasOwn(account.documents ?? {}, id)
          ? json(res, { documentId: id, ...account.documents![id] }) : missing();
      case 'calendarList.list': {
        const calendars = [
          { id: account.email, primary: true },
          ...Object.keys(account.events ?? {}).filter(id => id !== 'primary' && id !== account.email).map(id => ({ id })),
        ];
        const { items, next } = listPage(calendars, 'maxResults');
        return json(res, { kind: 'calendar#calendarList', items, ...(next ? { nextPageToken: next } : {}) });
      }
    }
    const calendar = id === account.email ? 'primary' : id;
    const events = Object.hasOwn(account.events ?? {}, calendar) ? account.events![calendar] : [];
    if (operation === 'events.list') {
      const min = query('timeMin');
      const max = query('timeMax');
      const search = query('q').toLowerCase();
      const filters = url.searchParams.getAll('privateExtendedProperty');
      const selected = events.filter(event =>
        (!min || eventTime(event, 'end') > Date.parse(min))
        && (!max || eventTime(event, 'start') < Date.parse(max))
        && (!search || ['summary', 'description', 'location'].some(key => field(event, key).toLowerCase().includes(search)))
        && privatePropertiesMatch(event, filters));
      if (query('orderBy') === 'startTime') selected.sort((a, b) => eventTime(a, 'start') - eventTime(b, 'start'));
      const { items, next } = listPage(selected, 'maxResults');
      return json(res, { kind: 'calendar#events', items, ...(next ? { nextPageToken: next } : {}) });
    }
    if (operation === 'events.insert') {
      const eventId = field(body, 'id') || state.next('calendar-event');
      if (events.some(event => event.id === eventId)) return error(409, 'ALREADY_EXISTS');
      const event = { ...body, id: eventId, status: 'confirmed', kind: 'calendar#event', etag: `"${state.next('calendar-etag')}"` };
      account.events = { ...account.events, [calendar]: [...events, event] };
      return json(res, event);
    }
    const index = events.findIndex(event => event.id === child);
    if (index < 0) return missing();
    if (operation === 'events.get') return json(res, events[index]);
    const etag = req.headers['if-match'];
    if (etag && etag !== '*' && etag !== events[index].etag) return error(412, 'FAILED_PRECONDITION');
    events[index] = { ...events[index], ...body, id: child, kind: 'calendar#event', etag: `"${state.next('calendar-etag')}"` };
    return json(res, events[index]);
  }
  return missing();
}
