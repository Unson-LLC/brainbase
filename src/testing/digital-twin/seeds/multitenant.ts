import type { DigitalTwinSeed, WorkosMembershipSeed, WorkosUserSeed } from '../state.js';

/** The standard tenants. `alpha` stands for the operator, `beta` for a customer, `gamma` for an unrelated company. */
export const TENANTS = Object.freeze({
  alpha: Object.freeze({ id: 'org_tenant_alpha', slug: 'tenant-alpha', name: 'Tenant Alpha' }),
  beta: Object.freeze({ id: 'org_tenant_beta', slug: 'tenant-beta', name: 'Tenant Beta' }),
  gamma: Object.freeze({ id: 'org_tenant_gamma', slug: 'tenant-gamma', name: 'Tenant Gamma' }),
});
export type TenantKey = keyof typeof TENANTS;
export const ROLES = Object.freeze(['ceo', 'gm', 'member', 'bot'] as const);
export type RoleKey = (typeof ROLES)[number];

/** Permissions per role. Bots read only. */
export const ROLE_PERMISSIONS: Readonly<Record<RoleKey, readonly string[]>> = Object.freeze({
  ceo: Object.freeze(['organization:admin', 'members:read', 'members:write', 'meetings:read', 'meetings:write', 'tasks:read', 'tasks:write']),
  gm: Object.freeze(['members:read', 'meetings:read', 'meetings:write', 'tasks:read', 'tasks:write']),
  member: Object.freeze(['meetings:read', 'tasks:read', 'tasks:write']),
  bot: Object.freeze(['meetings:read']),
});

export interface Principal {
  readonly id: string;
  readonly tenant: TenantKey;
  readonly organizationId: string;
  readonly role: RoleKey;
  readonly email: string;
  readonly membershipId: string;
  /** Synthetic Slack user id carried as a WorkOS SlackOAuth identity. Bots have none. */
  readonly slackUserId: string | null;
}

const tenantKeys = Object.keys(TENANTS) as TenantKey[];
/** The 12 principals, keyed `<tenant>.<role>`, for example `PRINCIPALS['beta.gm']`. */
export const PRINCIPALS: Readonly<Record<`${TenantKey}.${RoleKey}`, Principal>> = Object.freeze(Object.fromEntries(
  tenantKeys.flatMap(tenant => ROLES.map(role => [`${tenant}.${role}`, Object.freeze({
    id: `user_${tenant}_${role}`,
    tenant,
    organizationId: TENANTS[tenant].id,
    role,
    email: `${tenant}-${role}@${TENANTS[tenant].slug}.example.invalid`,
    membershipId: `om_${tenant}_${role}`,
    slackUserId: role === 'bot' ? null : `U${tenant.toUpperCase()}${role.toUpperCase()}`,
  })])),
) as Record<`${TenantKey}.${RoleKey}`, Principal>);

/** Synthetic client and keys. None of them is a real WorkOS credential. */
export const WORKOS_TWIN_CLIENT = Object.freeze({
  id: 'client_twin_brainbase',
  /** Loopback redirect URIs match on any port (RFC 8252 section 7.3). */
  redirectUris: Object.freeze(['http://127.0.0.1/api/auth/workos/callback', 'http://127.0.0.1/callback']),
  /** Environment-wide key, as a real WorkOS API key behaves. */
  apiKey: 'twin_api_key_environment',
  /** Management API keys that only see one tenant, for leak tests. They cannot authenticate a code or token exchange. */
  tenantApiKeys: Object.freeze(Object.fromEntries(tenantKeys.map(tenant => [tenant, `twin_api_key_${tenant}`])) as Record<TenantKey, string>),
});

export const MULTITENANT_CLOCK = '2026-12-02T00:00:00.000Z';

/** The standard deterministic seed: 3 tenants x 4 roles. Every call returns a new, equal value. */
export function multitenantSeed(): DigitalTwinSeed {
  const principals = Object.values(PRINCIPALS);
  const users: WorkosUserSeed[] = principals.map(principal => ({
    id: principal.id,
    email: principal.email,
    email_verified: true,
    first_name: TENANTS[principal.tenant].name,
    last_name: principal.role.toUpperCase(),
    identities: principal.slackUserId ? [{ idp_id: principal.slackUserId, type: 'OAuth', provider: 'SlackOAuth' }] : [],
  }));
  const memberships: WorkosMembershipSeed[] = principals.map(principal => ({
    id: principal.membershipId, user_id: principal.id, organization_id: principal.organizationId, role: principal.role, status: 'active',
  }));
  return {
    clock: { now: MULTITENANT_CLOCK },
    workos: {
      clients: [{ id: WORKOS_TWIN_CLIENT.id, redirect_uris: [...WORKOS_TWIN_CLIENT.redirectUris] }],
      api_keys: [
        { key: WORKOS_TWIN_CLIENT.apiKey, client_id: WORKOS_TWIN_CLIENT.id },
        ...tenantKeys.map(tenant => ({
          key: WORKOS_TWIN_CLIENT.tenantApiKeys[tenant], client_id: WORKOS_TWIN_CLIENT.id, organizations: [TENANTS[tenant].id],
        })),
      ],
      organizations: tenantKeys.map(tenant => ({ id: TENANTS[tenant].id, name: TENANTS[tenant].name })),
      users,
      memberships,
      roles: Object.fromEntries(ROLES.map(role => [role, [...ROLE_PERMISSIONS[role]]])),
      bot_roles: ['bot'],
    },
  };
}
