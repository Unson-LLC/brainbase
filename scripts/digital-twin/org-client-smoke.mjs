// Drive the unmodified brainbase-organization WorkOS client against the built Twin on both connection paths.
// Usage: node scripts/digital-twin/org-client-smoke.mjs <brainbase dist> <copied organization client dir>
const [twinDist, orgDir] = process.argv.slice(2);
const { startDigitalTwin, multitenantSeed, PRINCIPALS, WORKOS_TWIN_CLIENT: client } = await import(`${twinDist}/testing/digital-twin/index.js`);
const { createWorkosAuthProvider } = await import(`${orgDir}/organization-auth/providers/workos-auth-provider.js`);
const { createWorkosOrganizationMembershipsReader } = await import(`${orgDir}/organization-server/memberships-reader.js`);
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const req = { protocol: 'http', headers: { host: '127.0.0.1:4100' } };
const twin = await startDigitalTwin({ seed: multitenantSeed() });
try {
  for (const [label, apiBaseUrl, fetchImpl] of [['A loopback base + fetch', twin.urls.workosApi, globalThis.fetch], ['B default base + twin.fetch', undefined, twin.fetch]]) {
    const principal = PRINCIPALS['beta.gm'];
    const provider = createWorkosAuthProvider({ env: {}, clientId: client.id, apiKey: client.apiKey, ...(apiBaseUrl ? { apiBaseUrl } : {}), fetchImpl, registrationBinding: true });
    twin.control.workos.signInAs(principal.id);
    const authorizeUrl = provider.buildAuthorizationUrl('synthetic-state', req);
    const redirect = await fetchImpl(authorizeUrl, { redirect: 'manual' });
    const location = new URL(redirect.headers.get('location'));
    assert(location.searchParams.get('state') === 'synthetic-state', 'state');
    const result = await provider.exchangeCode(location.searchParams.get('code'), req);
    assert(result.user.id === principal.id && result.workosIdentity.organizationId === principal.organizationId, 'exchange');
    const identity = provider.resolveIdentity(result);
    assert(identity.subject === principal.slackUserId, 'slack identity');
    const reader = createWorkosOrganizationMembershipsReader({ apiKey: client.apiKey, ...(apiBaseUrl ? { apiBaseUrl } : {}), fetchImpl });
    const memberships = await reader(principal.id);
    assert(JSON.stringify(memberships) === JSON.stringify([{ organizationId: principal.organizationId, status: 'active' }]), 'memberships');
    let refused = false;
    try { await provider.exchangeCode(location.searchParams.get('code'), req); } catch (error) { refused = error.code === 'provider_exchange_failed'; }
    assert(refused, 'second exchange must fail');
    twin.inject({ provider: 'workos', match: 'organization_memberships.list', respond: { status: 503 } });
    let failed = false;
    try { await reader(principal.id); } catch (error) { failed = /\(503\)/.test(error.message); }
    assert(failed, 'memberships 503 must surface');
    console.log(`PASS ${label}: subject=${identity.subject} org=${result.workosIdentity.organizationId}`);
  }
} finally {
  await twin.close();
}
