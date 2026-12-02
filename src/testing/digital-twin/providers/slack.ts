import { createHash, generateKeyPair, sign } from 'node:crypto';
import { promisify } from 'node:util';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { bearer, field, json, page, readBody, record } from '../http.js';
import type { SlackMessage, SlackWorkspaceSeed, TwinState } from '../state.js';

const scopes = new Map([
  ['chat.postMessage', ['chat:write']],
  ['conversations.history', ['channels:history', 'groups:history', 'im:history', 'mpim:history']],
  ['conversations.replies', ['channels:history', 'groups:history', 'im:history', 'mpim:history']],
  ['search.messages', ['search:read']],
  ['users.list', ['users:read']], ['users.info', ['users:read']],
  ['auth.test', []], ['openid.connect.userInfo', ['openid']],
]);

function resolveChannel(team: SlackWorkspaceSeed, id: string) {
  if (!id.startsWith('U')) return team.channels.find(channel => channel.id === id);
  if (!team.users.some(user => user.id === id)) return undefined;

  const dmId = `D${id}`;
  const existing = team.channels.find(channel => channel.id === dmId);
  if (existing) return existing;
  const dm: SlackWorkspaceSeed['channels'][number] = { id: dmId };
  team.channels.push(dm);
  return dm;
}

export async function createSlackHandler() {
  const { privateKey, publicKey } = await promisify(generateKeyPair)('rsa', { modulusLength: 2048 });
  const publicJwk = publicKey.export({ format: 'jwk' });
  const kid = createHash('sha256').update(publicJwk.n!).digest('base64url');
  const jwk = { ...publicJwk, kid, alg: 'RS256', use: 'sig' };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return async (state: TwinState, url: URL, req: IncomingMessage, res: ServerResponse) => {
    const method = url.pathname === '/slack/openid/connect/keys' ? 'openid.connect.keys'
      : /^\/slack\/api\/([^/]+)$/.exec(url.pathname)?.[1];
    const exchange = method === 'openid.connect.token' || method === 'oauth.v2.access';
    if (!method || (!scopes.has(method) && !exchange && method !== 'openid.connect.keys')) {
      return json(res, { ok: false, error: 'unknown_method' }, 404);
    }
    if (req.method !== 'POST' && req.method !== 'GET' || (exchange || method === 'chat.postMessage') && req.method !== 'POST') {
      return json(res, { ok: false, error: 'method_not_supported' }, 405);
    }

    record(state, 'slack', method, req);
    const fault = state.takeFault('slack', method);
    const error = (code: string, status = 200, headers?: Record<string, string>) =>
      json(res, { ok: false, error: code }, status, headers);
    if (fault && 'status' in fault) {
      if (fault.status === 429) return error('ratelimited', 429, { 'retry-after': String(fault.retryAfter) });
      return error(fault.status === 401 ? 'invalid_auth' : 'internal_error', fault.status);
    }
    const slackError = fault && 'slackError' in fault ? fault.slackError : undefined;
    if (slackError && slackError !== 'missing_scope') return error(slackError);
    if (method === 'openid.connect.keys') return json(res, { keys: [jwk] });

    const params = { ...Object.fromEntries(url.searchParams), ...await readBody(req) };
    const workspaces = state.seed.slack?.workspaces ?? [];
    const key = bearer(req) || field(params, 'token');
    // Look up credentials only by own keys, including when seed objects came from JSON.
    const team = workspaces.find(workspace => Object.hasOwn(workspace.tokens, key));
    const token = team?.tokens[key];
    const required = scopes.get(method) ?? [];
    if (slackError === 'missing_scope' || (token && required.length && !required.some(scope => token.scopes.includes(scope)))) {
      return json(res, { ok: false, error: 'missing_scope', needed: required.join(','), provided: token?.scopes.join(',') ?? '' });
    }

    if (exchange) {
      const code = field(params, 'code');
      const team = workspaces.find(workspace => Object.hasOwn(workspace.codes ?? {}, code));
      const grant = team?.codes?.[code];
      if (!team || !grant || !Object.hasOwn(team.tokens, grant.token)) return error('invalid_code');
      if (grant.clientId !== field(params, 'client_id')) return error('invalid_client_id');
      if (grant.clientSecret !== field(params, 'client_secret')) return error('bad_client_secret');
      if (grant.redirectUri && grant.redirectUri !== field(params, 'redirect_uri')) return error('bad_redirect_uri');
      const token = team.tokens[grant.token];
      const scope = token.scopes.join(',');
      delete team.codes![code];
      if (method === 'oauth.v2.access') {
        return json(res, { ok: true, access_token: grant.token, token_type: 'bot', scope,
          bot_user_id: token.user, team: { id: team.id, name: team.name ?? team.id },
          authed_user: { id: token.user } });
      }
      const user = team.users.find(person => person.id === token.user);
      const iat = Math.floor(state.now / 1000);
      const claims = {
        iss: 'https://slack.com', sub: token.user, aud: grant.clientId, iat, exp: iat + 3600,
        nonce: grant.nonce, name: user?.real_name ?? user?.name, email: user?.profile?.email,
        email_verified: Boolean(user?.profile?.email),
        'https://slack.com/team_id': team.id, 'https://slack.com/user_id': token.user,
        'https://slack.com/team_name': team.name,
      };
      const signed = `${encode({ alg: 'RS256', kid: jwk.kid, typ: 'JWT' })}.${encode(claims)}`;
      const id_token = `${signed}.${sign('RSA-SHA256', Buffer.from(signed), privateKey).toString('base64url')}`;
      return json(res, { ok: true, access_token: grant.token, token_type: 'Bearer', scope, id_token });
    }

    if (!team || !token) return error('invalid_auth');

    const user = team.users.find(person => person.id === token.user);
    const identity = { team_id: team.id, user_id: token.user, bot_id: token.bot };
    switch (method) {
      case 'auth.test':
        return json(res, { ok: true, ...identity, team: team.name ?? team.id, user: user?.name,
          url: `https://${team.id.toLowerCase()}.slack.com/` });
      case 'openid.connect.userInfo':
        return json(res, { ok: true, sub: token.user, name: user?.real_name ?? user?.name,
          email: user?.profile?.email, email_verified: Boolean(user?.profile?.email),
          'https://slack.com/team_id': team.id, 'https://slack.com/user_id': token.user });
      case 'users.info': {
        const requested = team.users.find(person => person.id === field(params, 'user'));
        return requested ? json(res, { ok: true, user: requested }) : error('user_not_found');
      }
      case 'users.list': {
        const { items, next } = page(team.users, field(params, 'cursor'), field(params, 'limit'), 100);
        return json(res, { ok: true, members: items, response_metadata: { next_cursor: next } });
      }
      case 'search.messages': {
        const query = field(params, 'query').toLowerCase();
        const matches = team.channels.flatMap(channel => (channel.messages ?? [])
          .filter(message => message.text.toLowerCase().includes(query))
          .map(message => ({ ...message, channel: { id: channel.id } })));
        return json(res, { ok: true, query, messages: { matches, total: matches.length } });
      }
    }

    const channel = resolveChannel(team, field(params, 'channel'));
    if (!channel) return error('channel_not_found');
    const messages = channel.messages ?? [];
    if (method === 'chat.postMessage') {
      const text = field(params, 'text');
      if (!text) return error('no_text');
      const thread = field(params, 'thread_ts');
      if (thread && !messages.some(item => item.ts === thread && !item.thread_ts)) return error('thread_not_found');
      let ts: string;
      do {
        const micros = BigInt(state.now) * 1000n + BigInt(++state.sequence);
        ts = `${micros / 1_000_000n}.${String(micros % 1_000_000n).padStart(6, '0')}`;
      } while (messages.some(item => item.ts === ts));
      const message: SlackMessage = { ts, text, user: token.user, bot_id: token.bot, ...(thread ? { thread_ts: thread } : {}) };
      (channel.messages ??= []).push(message);
      return json(res, { ok: true, channel: channel.id, ts, message });
    }
    const thread = field(params, 'ts');
    if (method === 'conversations.replies' && !messages.some(item => item.ts === thread)) return error('thread_not_found');
    const matches = method === 'conversations.replies'
      ? messages.filter(item => item.ts === thread || item.thread_ts === thread)
      : messages.filter(item => !item.thread_ts).reverse();
    const { items, next } = page(matches, field(params, 'cursor'), field(params, 'limit'), 100);
    return json(res, { ok: true, messages: items, has_more: Boolean(next), response_metadata: { next_cursor: next } });
  };
}
