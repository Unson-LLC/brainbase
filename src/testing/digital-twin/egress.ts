const routes = new Map([
  ['https://slack.com', '/slack'],
  ['https://oauth2.googleapis.com', '/google/oauth2'],
  ['https://openidconnect.googleapis.com', '/google/openid'],
  ['https://gmail.googleapis.com', '/google/gmail'],
  ['https://docs.googleapis.com', '/google/docs'],
  ['https://www.googleapis.com', '/google/www'],
  ['https://mcp.tactiq.io', '/tactiq'],
  ['https://mcp.plaud.ai', '/plaud'],
]);

export class TwinEgressError extends Error {
  constructor(origin: string) {
    super(`Digital Twin has no route for ${origin}`);
    this.name = 'TwinEgressError';
  }
}

export function createTwinFetch(origin: string): typeof fetch {
  return async (input, init) => {
    const raw = input instanceof Request ? input.url : input;
    const source = new URL(raw);
    const prefix = routes.get(source.origin);
    if (!prefix || source.username || source.password) throw new TwinEgressError(source.origin);
    const meeting = prefix === '/tactiq' || prefix === '/plaud';
    const providerPath = meeting && source.pathname === '/' ? '/mcp' : source.pathname;
    const target = `${origin}${prefix}${providerPath}${source.search}`;
    const request = new Request(input, init);
    // A provider response must never forward credentials or requests outside the Twin.
    return fetch(new Request(target, request), { redirect: 'manual' });
  };
}
