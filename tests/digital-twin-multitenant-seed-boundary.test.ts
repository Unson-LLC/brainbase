import { describe, expect, it } from 'vitest';
import {
  MULTITENANT_CLOCK,
  PRINCIPALS,
  ROLES,
  ROLE_PERMISSIONS,
  TENANTS,
  WORKOS_TWIN_CLIENT,
  multitenantSeed,
} from '../src/testing/digital-twin/seeds/multitenant.js';
import type { Principal, RoleKey, TenantKey } from '../src/testing/digital-twin/seeds/multitenant.js';

const tenantKeys = Object.keys(TENANTS) as TenantKey[];
const principals = Object.values(PRINCIPALS) as Principal[];

function workos() {
  const seed = multitenantSeed();
  if (!seed.workos) throw new Error('multitenantSeed() must include a workos section');
  return seed.workos;
}

describe('TENANTS', () => {
  it('has exactly the three standard tenants in a fixed order', () => {
    expect(tenantKeys).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('derives id, slug and name from the tenant key', () => {
    for (const key of tenantKeys) {
      const title = key[0].toUpperCase() + key.slice(1);
      expect(TENANTS[key]).toEqual({ id: `org_tenant_${key}`, slug: `tenant-${key}`, name: `Tenant ${title}` });
    }
  });

  it('keeps ids, slugs and names unique across tenants', () => {
    for (const field of ['id', 'slug', 'name'] as const) {
      const values = tenantKeys.map(key => TENANTS[key][field]);
      expect(new Set(values).size).toBe(values.length);
    }
  });

  it('is deeply frozen', () => {
    expect(Object.isFrozen(TENANTS)).toBe(true);
    for (const key of tenantKeys) expect(Object.isFrozen(TENANTS[key])).toBe(true);
  });
});

describe('ROLES and ROLE_PERMISSIONS', () => {
  it('lists the four roles in a fixed order without duplicates', () => {
    expect([...ROLES]).toEqual(['ceo', 'gm', 'member', 'bot']);
    expect(new Set(ROLES).size).toBe(ROLES.length);
    expect(Object.isFrozen(ROLES)).toBe(true);
  });

  it('defines permissions for exactly the declared roles', () => {
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual([...ROLES].sort());
  });

  it('uses unique resource:action permission strings', () => {
    for (const role of ROLES) {
      const permissions = ROLE_PERMISSIONS[role];
      expect(new Set(permissions).size).toBe(permissions.length);
      for (const permission of permissions) expect(permission).toMatch(/^[a-z]+:[a-z]+$/);
    }
  });

  it('nests permissions strictly: bot < member < gm < ceo', () => {
    const order: RoleKey[] = ['bot', 'member', 'gm', 'ceo'];
    for (let index = 1; index < order.length; index += 1) {
      const lower = ROLE_PERMISSIONS[order[index - 1]];
      const higher = ROLE_PERMISSIONS[order[index]];
      for (const permission of lower) expect(higher).toContain(permission);
      expect(higher.length).toBeGreaterThan(lower.length);
    }
  });

  it('gives organization:admin only to ceo', () => {
    for (const role of ROLES) {
      expect(ROLE_PERMISSIONS[role].includes('organization:admin')).toBe(role === 'ceo');
    }
  });

  it('keeps bots read-only', () => {
    expect([...ROLE_PERMISSIONS.bot]).toEqual(['meetings:read']);
    for (const permission of ROLE_PERMISSIONS.bot) expect(permission.endsWith(':read')).toBe(true);
  });

  it('is frozen at both levels', () => {
    expect(Object.isFrozen(ROLE_PERMISSIONS)).toBe(true);
    for (const role of ROLES) expect(Object.isFrozen(ROLE_PERMISSIONS[role])).toBe(true);
  });
});

describe('PRINCIPALS', () => {
  it('has one principal per tenant x role, keyed <tenant>.<role>', () => {
    const expectedKeys = tenantKeys.flatMap(tenant => ROLES.map(role => `${tenant}.${role}`));
    expect(Object.keys(PRINCIPALS)).toEqual(expectedKeys);
    expect(principals).toHaveLength(12);
    for (const tenant of tenantKeys) {
      for (const role of ROLES) {
        const principal = PRINCIPALS[`${tenant}.${role}`];
        expect(principal.tenant).toBe(tenant);
        expect(principal.role).toBe(role);
      }
    }
  });

  it('points each principal at its own tenant organization', () => {
    for (const principal of principals) {
      expect(principal.organizationId).toBe(TENANTS[principal.tenant].id);
    }
  });

  it('keeps user ids, membership ids and emails unique', () => {
    for (const field of ['id', 'membershipId', 'email'] as const) {
      const values = principals.map(principal => principal[field]);
      expect(new Set(values).size).toBe(values.length);
    }
  });

  it('uses only reserved .invalid email domains under the tenant slug', () => {
    for (const principal of principals) {
      expect(principal.email).toBe(`${principal.tenant}-${principal.role}@${TENANTS[principal.tenant].slug}.example.invalid`);
      expect(principal.email.endsWith('.invalid')).toBe(true);
    }
  });

  it('gives a unique synthetic Slack id to humans and none to bots', () => {
    const slackIds: string[] = [];
    for (const principal of principals) {
      if (principal.role === 'bot') {
        expect(principal.slackUserId).toBeNull();
      } else {
        expect(principal.slackUserId).toMatch(/^U[A-Z]+$/);
        slackIds.push(principal.slackUserId as string);
      }
    }
    expect(slackIds).toHaveLength(9);
    expect(new Set(slackIds).size).toBe(slackIds.length);
  });

  it('never lets one tenant\'s principal identifiers mention another tenant', () => {
    for (const principal of principals) {
      for (const other of tenantKeys.filter(key => key !== principal.tenant)) {
        expect(principal.id).not.toContain(other);
        expect(principal.membershipId).not.toContain(other);
        expect(principal.email).not.toContain(other);
        expect(principal.organizationId).not.toBe(TENANTS[other].id);
      }
    }
  });

  it('is frozen at both levels', () => {
    expect(Object.isFrozen(PRINCIPALS)).toBe(true);
    for (const principal of principals) expect(Object.isFrozen(principal)).toBe(true);
  });
});

describe('MULTITENANT_CLOCK', () => {
  it('is a canonical UTC ISO-8601 instant that round-trips exactly', () => {
    expect(MULTITENANT_CLOCK).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const parsed = new Date(MULTITENANT_CLOCK);
    expect(Number.isNaN(parsed.getTime())).toBe(false);
    expect(parsed.toISOString()).toBe(MULTITENANT_CLOCK);
  });

  it('sits exactly on a UTC midnight boundary', () => {
    const parsed = new Date(MULTITENANT_CLOCK);
    expect(parsed.getUTCHours()).toBe(0);
    expect(parsed.getUTCMinutes()).toBe(0);
    expect(parsed.getUTCSeconds()).toBe(0);
    expect(parsed.getUTCMilliseconds()).toBe(0);
    expect(parsed.getTime() % 86_400_000).toBe(0);
  });

  it('is the clock the seed starts from', () => {
    expect(multitenantSeed().clock).toEqual({ now: MULTITENANT_CLOCK });
  });
});

describe('multitenantSeed()', () => {
  it('is deterministic: every call returns an equal but distinct value', () => {
    const first = multitenantSeed();
    const second = multitenantSeed();
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    expect(second.workos).not.toBe(first.workos);
    expect(second.workos?.users).not.toBe(first.workos?.users);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it('does not share mutable state between calls or with the frozen constants', () => {
    const mutated = multitenantSeed();
    mutated.workos?.users.pop();
    mutated.workos?.roles.bot.push('tasks:write');
    mutated.workos?.clients[0].redirect_uris.push('http://127.0.0.1/evil');
    const fresh = workos();
    expect(fresh.users).toHaveLength(12);
    expect(fresh.roles.bot).toEqual(['meetings:read']);
    expect([...ROLE_PERMISSIONS.bot]).toEqual(['meetings:read']);
    expect(fresh.clients[0].redirect_uris).toEqual([...WORKOS_TWIN_CLIENT.redirectUris]);
  });

  it('includes only the clock and workos sections', () => {
    expect(Object.keys(multitenantSeed()).sort()).toEqual(['clock', 'workos']);
  });

  it('seeds one organization per tenant, matching TENANTS', () => {
    expect(workos().organizations).toEqual(tenantKeys.map(key => ({ id: TENANTS[key].id, name: TENANTS[key].name })));
  });

  it('seeds one user per principal with consistent identity data', () => {
    const { users } = workos();
    expect(users.map(user => user.id)).toEqual(principals.map(principal => principal.id));
    for (const [index, user] of users.entries()) {
      const principal = principals[index];
      expect(user.email).toBe(principal.email);
      expect(user.email_verified).toBe(true);
      expect(user.first_name).toBe(TENANTS[principal.tenant].name);
      expect(user.last_name).toBe(principal.role.toUpperCase());
      if (principal.slackUserId === null) {
        expect(user.identities).toEqual([]);
      } else {
        expect(user.identities).toEqual([{ idp_id: principal.slackUserId, type: 'OAuth', provider: 'SlackOAuth' }]);
      }
    }
  });

  it('seeds exactly one active membership per user, inside that user\'s own tenant', () => {
    const { users, memberships, organizations } = workos();
    const userIds = new Set(users.map(user => user.id));
    const orgIds = new Set(organizations.map(org => org.id));
    expect(memberships).toHaveLength(users.length);
    expect(new Set(memberships.map(m => m.id)).size).toBe(memberships.length);
    expect(new Set(memberships.map(m => m.user_id)).size).toBe(memberships.length);
    for (const membership of memberships) {
      expect(userIds.has(membership.user_id)).toBe(true);
      expect(orgIds.has(membership.organization_id)).toBe(true);
      expect(membership.status).toBe('active');
      const principal = principals.find(p => p.id === membership.user_id) as Principal;
      expect(membership.id).toBe(principal.membershipId);
      expect(membership.organization_id).toBe(principal.organizationId);
      expect(membership.role).toBe(principal.role);
    }
  });

  it('gives each organization exactly one member of every role', () => {
    const { memberships, organizations } = workos();
    for (const org of organizations) {
      const roles = memberships.filter(m => m.organization_id === org.id).map(m => m.role);
      expect(roles).toEqual([...ROLES]);
    }
  });

  it('only uses membership roles that the seed defines permissions for', () => {
    const { memberships, roles } = workos();
    for (const membership of memberships) expect(Object.keys(roles)).toContain(membership.role);
    expect(roles).toEqual(Object.fromEntries(ROLES.map(role => [role, [...ROLE_PERMISSIONS[role]]])));
  });

  it('marks only bot as a bot role, and bot users have no Slack identity', () => {
    const { bot_roles, users, memberships } = workos();
    expect(bot_roles).toEqual(['bot']);
    const botUserIds = new Set(memberships.filter(m => m.role === 'bot').map(m => m.user_id));
    expect(botUserIds.size).toBe(tenantKeys.length);
    for (const user of users) {
      if (botUserIds.has(user.id)) expect(user.identities).toEqual([]);
      else expect(user.identities).toHaveLength(1);
    }
  });

  it('registers the single synthetic client with loopback-only redirect URIs', () => {
    const { clients } = workos();
    expect(clients).toEqual([{ id: WORKOS_TWIN_CLIENT.id, redirect_uris: [...WORKOS_TWIN_CLIENT.redirectUris] }]);
    for (const uri of clients[0].redirect_uris) expect(new URL(uri).hostname).toBe('127.0.0.1');
  });

  it('has one environment-wide key and one key scoped to each tenant only', () => {
    const { api_keys, organizations } = workos();
    expect(api_keys).toHaveLength(1 + tenantKeys.length);
    expect(new Set(api_keys.map(k => k.key)).size).toBe(api_keys.length);
    for (const key of api_keys) expect(key.client_id).toBe(WORKOS_TWIN_CLIENT.id);

    const [environmentKey, ...tenantScoped] = api_keys;
    expect(environmentKey).toEqual({ key: WORKOS_TWIN_CLIENT.apiKey, client_id: WORKOS_TWIN_CLIENT.id });
    expect(environmentKey.organizations).toBeUndefined();

    const orgIds = new Set(organizations.map(org => org.id));
    for (const [index, tenant] of tenantKeys.entries()) {
      const scoped = tenantScoped[index];
      expect(scoped.key).toBe(WORKOS_TWIN_CLIENT.tenantApiKeys[tenant]);
      expect(scoped.organizations).toEqual([TENANTS[tenant].id]);
      for (const org of scoped.organizations ?? []) expect(orgIds.has(org)).toBe(true);
    }
    const scopedOrgs = tenantScoped.flatMap(k => k.organizations ?? []);
    expect(new Set(scopedOrgs).size).toBe(scopedOrgs.length);
  });
});
