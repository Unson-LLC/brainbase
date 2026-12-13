import { createHash } from 'node:crypto';

export interface SlackUserSeed {
  id: string;
  name?: string;
  real_name?: string;
  profile?: { email?: string; display_name?: string };
}
export interface SlackMessage {
  ts: string;
  text: string;
  user?: string;
  bot_id?: string;
  thread_ts?: string;
}
export interface SlackWorkspaceSeed {
  id: string;
  name?: string;
  users: SlackUserSeed[];
  channels: { id: string; messages?: SlackMessage[] }[];
  tokens: Record<string, { user?: string; bot?: string; scopes: string[] }>;
  codes?: Record<string, { token: string; clientId: string; clientSecret: string; redirectUri?: string; nonce?: string }>;
}
export interface GoogleAccountSeed {
  email: string;
  sub?: string;
  name?: string;
  messages?: { id: string; threadId: string; labelIds?: string[]; snippet?: string; payload?: object; raw?: string }[];
  files?: { id: string; name: string; mimeType: string; exports?: Record<string, string> }[];
  documents?: Record<string, object>;
  events?: Record<string, Record<string, unknown>[]>;
}
export interface MeetingSeed {
  id: string;
  title: string;
  startedAt: string;
}
export interface MeetingUserSeed {
  id: string;
  meetings?: MeetingSeed[];
  files?: MeetingSeed[];
  transcripts?: Record<string, { speaker: string; text: string; startMs?: number; endMs?: number }[]>;
  notes?: Record<string, string>;
  access_required?: boolean;
}
export interface WorkosOrganizationSeed { id: string; name: string }
export interface WorkosIdentitySeed { idp_id: string; type: 'OAuth'; provider: string; email?: string }
export interface WorkosUserSeed {
  id: string;
  email: string;
  email_verified?: boolean;
  first_name?: string;
  last_name?: string;
  identities?: WorkosIdentitySeed[];
}
export interface WorkosMembershipSeed {
  id: string;
  user_id: string;
  organization_id: string;
  role: string;
  status?: 'active' | 'inactive' | 'pending';
}
/**
 * A synthetic API key. Without `organizations` it sees the whole environment, as a WorkOS key does, and may
 * authenticate its client. With `organizations` it is limited to the management API for those organizations.
 */
export interface WorkosApiKeySeed { key: string; client_id: string; organizations?: string[] }
export interface WorkosSeed {
  clients: { id: string; redirect_uris: string[] }[];
  api_keys: WorkosApiKeySeed[];
  organizations: WorkosOrganizationSeed[];
  users: WorkosUserSeed[];
  memberships: WorkosMembershipSeed[];
  /** Permissions each role slug grants. A role without an entry grants none. */
  roles: Record<string, string[]>;
  /** Role slugs that may only receive scoped tokens from the control API, never sign in or approve a device. */
  bot_roles?: string[];
}
export interface DigitalTwinSeed {
  clock?: { now: string };
  workos?: WorkosSeed;
  slack?: { workspaces: SlackWorkspaceSeed[] };
  google?: { accounts: GoogleAccountSeed[]; clients: { id: string; secret: string }[] };
  tactiq?: { users: MeetingUserSeed[] };
  plaud?: { users: MeetingUserSeed[] };
}
export type MeetingProvider = 'tactiq' | 'plaud';
export type TwinProvider = 'slack' | 'google' | MeetingProvider | 'workos';
export type FaultResponse =
  | { status: 429; retryAfter: number }
  | { status: 500 | 401 }
  | { status: 503 }
  | { status: 403; code: 'organization_request_scope_unsupported' }
  | { timeout: true }
  | { tokenExpired: true }
  | { slackError: string }
  | { mcpToolError: string }
  | { emptyList: true }
  | { duplicateIds: true };

export interface FaultRule {
  provider: TwinProvider;
  match: string;
  respond: FaultResponse;
  times?: number;
}
export interface TwinRequestLog {
  provider: TwinProvider;
  operation: string;
  method: string;
  authorization?: '[redacted]';
}
export interface GoogleAuthorization {
  clientId: string;
  redirectUri: string;
  scopes: string[];
  email: string;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item === Infinity) return 'Infinity';
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    }
    return item;
  });
}

export function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validFaultResponse(provider: TwinProvider, value: unknown): value is FaultResponse {
  if (!isObject(value)) return false;
  const keys = Object.keys(value).length;
  if (value.status === 429) {
    return keys === 2 && typeof value.retryAfter === 'number'
      && Number.isSafeInteger(value.retryAfter) && value.retryAfter >= 0;
  }
  if (provider === 'workos') {
    if (value.status === 403) return keys === 2 && value.code === 'organization_request_scope_unsupported';
    return keys === 1 && (value.status === 401 || value.status === 503 || value.timeout === true || value.tokenExpired === true);
  }
  if (keys !== 1) return false;
  if (value.status === 500 || value.status === 401) return true;
  if (provider === 'slack') return nonEmptyString(value.slackError);
  return (provider === 'tactiq' || provider === 'plaud')
    && (nonEmptyString(value.mcpToolError) || value.emptyList === true || value.duplicateIds === true);
}

function assertFaultRule(rule: unknown): asserts rule is FaultRule {
  if (!isObject(rule)) throw new TypeError('Expected a Twin fault rule object');
  const { provider, match, respond, times } = rule;
  if (provider !== 'slack' && provider !== 'google' && provider !== 'tactiq' && provider !== 'plaud' && provider !== 'workos') {
    throw new TypeError('Unknown Twin fault provider');
  }
  if (!nonEmptyString(match) || !validFaultResponse(provider, respond)) {
    throw new TypeError('Invalid Twin fault match or response');
  }
  if (times !== undefined && !(typeof times === 'number'
    && (times === Infinity || (Number.isSafeInteger(times) && times > 0)))) {
    throw new RangeError('Fault times must be a positive integer or Infinity');
  }
}

export class TwinState {
  readonly seed: DigitalTwinSeed;
  now: number;
  sequence = 0;
  faults: (FaultRule & { times: number })[] = [];
  requests: TwinRequestLog[] = [];
  googleCodes = new Map<string, GoogleAuthorization>();
  googleGrants = new Map<string, GoogleAuthorization & { active: boolean }>();
  googleAccess = new Map<string, { refresh: string; expiresAt: number }>();
  meetingGrants = new Map<string, { provider: MeetingProvider; user: string; active: boolean; clientId?: string }>();
  meetingAccess = new Map<string, { refresh: string; expiresAt: number }>();
  meetingClients = new Map<string, { provider: MeetingProvider; redirectUris: string[] }>();
  meetingCodes = new Map<string, { provider: MeetingProvider; user: string; clientId: string; redirectUri: string; challenge: string }>();
  workos = new WorkosState();

  constructor(seed: DigitalTwinSeed) {
    this.seed = structuredClone(seed);
    this.now = Date.parse(seed.clock?.now ?? '2026-12-02T00:00:00Z');
    if (!Number.isFinite(this.now)) throw new RangeError('Invalid Twin clock');
  }

  next(prefix: string) {
    this.sequence += 1;
    return `${prefix}-${this.sequence}`;
  }

  inject(rule: unknown) {
    assertFaultRule(rule);
    this.faults.push({
      provider: rule.provider, match: rule.match, respond: structuredClone(rule.respond), times: rule.times ?? 1,
    });
  }

  takeFault(provider: TwinProvider, operation: string) {
    const index = this.faults.findIndex(rule => rule.provider === provider && rule.match === operation);
    const rule = this.faults[index];
    if (!rule) return undefined;
    rule.times -= 1;
    if (rule.times === 0) this.faults.splice(index, 1);
    return rule.respond;
  }

  snapshot() {
    return structuredClone({
      seed: this.seed, now: this.now, sequence: this.sequence,
      faults: this.faults.map(rule => ({ ...rule, times: rule.times === Infinity ? 'Infinity' : rule.times })),
      requests: this.requests, googleCodes: [...this.googleCodes], googleGrants: [...this.googleGrants],
      googleAccess: [...this.googleAccess], meetingGrants: [...this.meetingGrants],
      meetingAccess: [...this.meetingAccess], meetingClients: [...this.meetingClients], meetingCodes: [...this.meetingCodes],
      ...(this.seed.workos ? { workos: this.workos.snapshot() } : {}),
    });
  }
}

export interface WorkosGrant {
  clientId: string;
  userId: string;
  organizationId: string | null;
  authenticationMethod: string;
  /** Permissions narrowed below the role, used for bot tokens. Undefined means the role's permissions. */
  permissions?: string[];
}
export type WorkosDeviceStatus = 'pending' | 'authorized' | 'denied' | 'consumed';

/**
 * WorkOS state. Values that differ between instances, such as the signing key, the port and signed
 * tokens, are kept out of it, so equal histories give equal digests. Access tokens are stored by jti.
 */
export class WorkosState {
  signIns: (Omit<WorkosGrant, 'clientId'>)[] = [];
  codes = new Map<string, WorkosGrant & { redirectUri: string; challenge?: string; expiresAt: number }>();
  devices = new Map<string, {
    clientId: string; userCode: string; status: WorkosDeviceStatus; expiresAt: number; interval: number; lastPoll?: number;
    grant?: WorkosGrant;
  }>();
  sessions = new Map<string, WorkosGrant & { status: 'active' | 'revoked'; refresh: string; createdAt: number; publicClient: boolean }>();
  refresh = new Map<string, { session: string; active: boolean }>();
  access = new Map<string, { session: string; expiresAt: number }>();

  snapshot() {
    return {
      signIns: this.signIns, codes: [...this.codes], devices: [...this.devices], sessions: [...this.sessions],
      refresh: [...this.refresh], access: [...this.access],
    };
  }
}
