/**
 * GraphAPISource Test
 * Graph SSOT APIからentity取得のテスト
 */

import { afterEach, describe, it } from 'vitest';
import { mock } from 'node:test';
import assert from 'node:assert';
import { GRAPH_ALIAS_TYPES, GraphAPISource, mergeGraphAliasPointers } from '../../src/sources/graphapi-source.js';
import type { TokenProvider } from '../../src/sources/graphapi-source.js';
import { getGraphFetchTypes } from '../../src/indexer/ontology.js';
import {
  buildIndex,
  getContextForTopic,
  getEntitiesByType,
  getEntity,
  resolveEntities,
  resolveOrgId,
  searchEntities,
} from '../../src/indexer/index.js';

describe('GraphAPISource', () => {
  it('projects the public app profile and tenant metadata without exposing raw payload fields', () => {
    const source = new GraphAPISource('http://localhost:31013', {
      getToken: mock.fn(async () => 'mock-token'),
      refresh: mock.fn(async () => {}),
    } as unknown as TokenProvider);

    const app = source.convertEntity({
      entity_id: 'app_sample_meetings',
      entity_type: 'app',
      project_code: 'brainbase',
      organization_id: 'example-company',
      tenant_id: 'ten_01JTESTTENANT00000000000000',
      payload: {
        app_id: 'sample-meetings',
        name: 'Sample Meetings',
        projects: ['brainbase'],
        parent_project: 'brainbase',
        parent_project_entity_id: 'prj_01JTESTPROJECT000000000000',
        repository: {
          owner: 'example-org',
          repo: 'sample-meetings',
          url: 'https://github.com/example-org/sample-meetings',
          token: 'do-not-expose',
        },
        environments: {
          production: {
            worker: 'sample-meetings-ingest',
            runtime: 'cloudflare-workers',
            endpoint: 'https://ingest.example.test',
            ai_service: 'workers-ai',
            data_services: ['d1:sample-meetings', 'r2:sample-meetings-audio'],
            async_services: ['queue:sample-meetings-transcription', 'queue:sample-meetings-transcription-dlq'],
            credential_ref: 'provider-profile:example',
            bindings: { secret: 'do-not-expose' },
          },
          secret: { token: 'do-not-expose' },
        },
        record_class: 'service_application',
        service_profile_eligible: true,
        api_key: 'do-not-expose',
      },
    });

    assert.equal(app.type, 'app');
    assert.equal(app.project, 'brainbase');
    assert.deepEqual(app.projects, ['brainbase']);
    assert.equal(app.parent_project, 'brainbase');
    assert.equal(app.parent_project_entity_id, 'prj_01JTESTPROJECT000000000000');
    assert.deepEqual(app.repository, {
      owner: 'example-org',
      repo: 'sample-meetings',
      url: 'https://github.com/example-org/sample-meetings',
    });
    assert.deepEqual(app.environments, {
      production: {
        worker: 'sample-meetings-ingest',
        runtime: 'cloudflare-workers',
        endpoint: 'https://ingest.example.test',
        ai_service: 'workers-ai',
        data_services: ['d1:sample-meetings', 'r2:sample-meetings-audio'],
        async_services: ['queue:sample-meetings-transcription', 'queue:sample-meetings-transcription-dlq'],
      },
    });
    assert.equal(app.record_class, 'service_application');
    assert.equal(app.service_profile_eligible, true);
    assert.deepEqual(app.operational_profile_coverage, {
      available_fields: [
        'projects',
        'repository',
        'parent_project',
        'parent_project_entity_id',
        'environments',
        'record_class',
        'service_profile_eligible',
      ],
      omitted_fields: ['summary'],
    });
    assert.equal(app.organization_id, 'example-company');
    assert.equal(app.tenant_id, 'ten_01JTESTTENANT00000000000000');
    const projected = JSON.stringify(app);
    assert.doesNotMatch(projected, /do-not-expose/);
    assert.doesNotMatch(projected, /credential_ref|bindings|api_key/);
    assert.equal('payload' in app, false);
  });

  it('keeps maintenance lifecycle, semantic state, and version separate from payload status', async () => {
    const mockTokenManager = {
      getToken: mock.fn(async () => 'mock-token'),
      refresh: mock.fn(async () => {}),
    } as unknown as TokenProvider;
    global.fetch = mock.fn(async (url: string) => {
      const type = new URL(url).searchParams.get('type');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          entities: type === 'decision' ? [{
            entity_id: 'dec_maintenance',
            entity_type: 'decision',
            project_code: 'brainbase',
            lifecycle_status: 'retired',
            semantic_state: 'superseded',
            version: 2,
            payload: { title: '旧判断', status: 'decided', statement: 'Graphを正本にする', rationale: '関係と決定を保持する', source_pointer: 'docs/policy.md', provenance: { commit: 'abc123' } },
          }] : [],
        }),
      };
    }) as any;

    const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
    await source.initialize();
    const [decision] = await source.getDecisions();

    assert.strictEqual(decision.status, 'decided');
    assert.strictEqual(decision.lifecycle_status, 'retired');
    assert.strictEqual(decision.lifecycle_state, 'retired');
    assert.strictEqual(decision.semantic_state, 'superseded');
    assert.strictEqual(decision.version, 2);
    assert.deepEqual(decision.retrieval_evidence, {
      statement: 'Graphを正本にする',
      rationale: '関係と決定を保持する',
      source_pointer: 'docs/policy.md',
      provenance: { commit: 'abc123' },
    });
  });

  it('projects extension status and canonical summary from Graph payloads', async () => {
    const mockTokenManager = {
      getToken: mock.fn(async () => 'mock-token'),
      refresh: mock.fn(async () => {}),
    } as unknown as TokenProvider;
    global.fetch = mock.fn(async (url: string) => {
      const type = new URL(url).searchParams.get('type');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          entities: type === 'product' ? [{
            entity_id: 'product_example-company_example-app',
            entity_type: 'product',
            project_code: 'example-app',
            payload: {
              name: 'DialogAI',
              status: 'maintenance',
              summary: '保守運用契約に基づいて稼働中。',
              description: '旧説明',
            },
          }] : [],
        }),
      };
    }) as any;

    const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
    await source.initialize();
    const products = await source.getExtensionEntities('product');

    assert.strictEqual(products.length, 1);
    assert.strictEqual(products[0].status, 'maintenance');
    assert.strictEqual(products[0].content, '保守運用契約に基づいて稼働中。');
  });

  it('fetches the Foundation extension types in the startup snapshot', async () => {
    const mockTokenManager = {
      getToken: mock.fn(async () => 'mock-token'),
      refresh: mock.fn(async () => {}),
    } as unknown as TokenProvider;
    const foundationTypes = ['objective', 'variable', 'model', 'constraint'];
    const mockFetch = mock.fn(async (url: string) => {
      const parsed = new URL(url);
      const type = parsed.searchParams.get('type');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          entities: parsed.pathname === '/api/info/graph/entities' && type && ['objective', 'model'].includes(type)
            ? [{ entity_id: `${type}_example`, entity_type: type, payload: { name: `Example ${type}` } }]
            : [],
        }),
      };
    });
    global.fetch = mockFetch as any;

    const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
    await source.initialize();
    const requested = mockFetch.mock.calls
      .map(call => new URL(call.arguments[0]))
      .filter(url => url.pathname === '/api/info/graph/entities')
      .map(url => url.searchParams.get('type'));
    for (const type of foundationTypes) assert.ok(requested.includes(type), type);

    const objectives = await source.getExtensionEntities('objective');
    assert.deepStrictEqual(objectives.map(item => [item.id, item.name]), [['objective_example', 'Example objective']]);
    assert.strictEqual((await source.getExtensionEntities('constraint')).length, 0);
    const index = await buildIndex(source);
    const resolved = resolveEntities(index, { query: 'model_example', types: ['model'] });
    assert.deepStrictEqual(resolved.unsupported_types, []);
    assert.strictEqual(resolved.candidates[0]?.entity_id, 'model_example');
  });

  it('searches the Graph API on demand for extension entities beyond the startup snapshot', async () => {
    const mockTokenManager = {
      getToken: mock.fn(async () => 'mock-token'),
      refresh: mock.fn(async () => {}),
    } as unknown as TokenProvider;
    const mockFetch = mock.fn(async (url: string) => {
      const parsed = new URL(url);
      assert.strictEqual(parsed.searchParams.get('type'), 'contact');
      assert.strictEqual(parsed.searchParams.get('query'), '青木');
      assert.strictEqual(parsed.searchParams.get('limit'), '500');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          entities: [{
            entity_id: 'contact_aoki_haruka',
            entity_type: 'contact',
            payload: {
              name: '青木 遥',
              company_name: '株式会社ExampleCo',
              email: 'haruka@example.test',
            },
          }],
        }),
      };
    });
    global.fetch = mockFetch as any;

    const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
    const contacts = await source.searchExtensionEntities('contact', '青木');

    assert.strictEqual(contacts.length, 1);
    assert.strictEqual(contacts[0].id, 'contact_aoki_haruka');
    assert.strictEqual(contacts[0].payload.company_name, '株式会社ExampleCo');
  });

  describe('initialize', () => {
    it('should fetch entities from Graph API', async () => {
      // Mock TokenManager
      const mockTokenManager = {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;

      // Mock fetch
      const mockFetch = mock.fn(async (url: string, options: any) => {
        if (String(url).includes('/api/info/graph/edges')) return { ok: true, status: 200, json: async () => ({ records: [] }) };
        const type = new URL(url).searchParams.get('type') || 'project';
        return {
          ok: true,
          status: 200,
          json: async () => ({
            entities: [
              {
                entity_id: `${type}_001`,
                entity_type: type,
                payload: {
                  code: 'brainbase',
                  name: 'brainbase',
                  status: 'active',
                  team: ['青木遥'],
                  orgs: ['Example Company'],
                },
              },
              {
                entity_id: `${type}_002`,
                entity_type: type,
                payload: {
                  name: '青木遥',
                  role: 'CEO',
                  org: 'Example Company',
                },
              },
            ],
          }),
        };
      });

      global.fetch = mockFetch as any;

      const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
      await source.initialize();

      // Entity reads, then one member_of read to orgs and one to projects for the person batch.
      assert.strictEqual(mockFetch.mock.callCount(), getGraphFetchTypes().length + GRAPH_ALIAS_TYPES.length + 2);
      const edgeTargets = mockFetch.mock.calls
        .map(call => new URL(call.arguments[0]))
        .filter(edgeUrl => edgeUrl.pathname === '/api/info/graph/edges')
        .map(edgeUrl => edgeUrl.searchParams.get('to_ids'));
      assert.deepStrictEqual(edgeTargets, ['org_001,org_002', 'project_001,project_002']);
      const [url, options] = mockFetch.mock.calls[0].arguments;
      assert.strictEqual(url, 'http://localhost:31013/api/info/graph/entities?type=project&limit=500');
      assert.strictEqual(options.headers['Authorization'], 'Bearer mock-token');
      assert.strictEqual(options.headers['x-brainbase-role'], undefined);
      assert.strictEqual(options.headers['x-brainbase-projects'], undefined);
      assert.strictEqual(options.headers['x-brainbase-clearance'], undefined);
    });

    it('should reject an incomplete snapshot and recover without publishing partial data', async () => {
      const mockTokenManager = {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;
      let unavailable = true;
      const mockFetch = mock.fn(async (url: string) => {
        const type = new URL(url).searchParams.get('type');
        if (unavailable && type === 'person') {
          return { ok: false, status: 503, statusText: 'Service Unavailable' };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            entities: type === 'project' ? [{
              entity_id: 'project_brainbase',
              entity_type: 'project',
              project_code: 'brainbase',
              payload: { code: 'brainbase', name: 'Brainbase' },
            }] : [],
          }),
        };
      });
      global.fetch = mockFetch as any;

      const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
      await assert.rejects(
        source.initialize(),
        (error: any) => {
          assert.strictEqual(error.code, 'graph_source_unavailable');
          assert.strictEqual(error.entityType, 'person');
          assert.strictEqual(error.status, 503);
          assert.match(error.message, /snapshot incomplete: failed to fetch person \(503 Service Unavailable\)/);
          return true;
        },
      );
      assert.deepStrictEqual(await source.getProjects(), []);

      unavailable = false;
      await source.initialize();
      assert.strictEqual((await source.getProjects()).length, 1);
    });

    it('should reject a successful response with a missing entities array', async () => {
      const mockTokenManager = {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;
      const mockFetch = mock.fn(async (url: string) => {
        const type = new URL(url).searchParams.get('type');
        return {
          ok: true,
          status: 200,
          json: async () => type === 'person' ? {} : { entities: [] },
        };
      });
      global.fetch = mockFetch as any;

      const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
      await assert.rejects(
        source.initialize(),
        (error: any) => {
          assert.strictEqual(error.code, 'graph_source_unavailable');
          assert.strictEqual(error.entityType, 'person');
          assert.match(error.message, /snapshot incomplete: person response did not include an entities array/);
          return true;
        },
      );
      assert.deepStrictEqual(await source.getProjects(), []);
    });

    it('should reject a record without a non-empty entity_id or id', async () => {
      const mockTokenManager = {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;
      const mockFetch = mock.fn(async (url: string) => {
        const type = new URL(url).searchParams.get('type');
        return {
          ok: true,
          status: 200,
          json: async () => type === 'person'
            ? { entities: [{ entity_type: 'person', payload: { name: 'Unknown' } }] }
            : { entities: [] },
        };
      });
      global.fetch = mockFetch as any;

      const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
      await assert.rejects(
        source.initialize(),
        (error: any) => {
          assert.strictEqual(error.code, 'graph_source_unavailable');
          assert.strictEqual(error.entityType, 'person');
          assert.match(error.message, /record at index 0 did not include a non-empty entity_id or id/);
          return true;
        },
      );
      assert.deepStrictEqual(await source.getPeople(), []);
    });

    it('should reject a record whose payload is not an object', async () => {
      const mockTokenManager = {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;
      const mockFetch = mock.fn(async (url: string) => {
        const type = new URL(url).searchParams.get('type');
        return {
          ok: true,
          status: 200,
          json: async () => type === 'person'
            ? { entities: [{ entity_id: 'person_invalid_payload', payload: [] }] }
            : { entities: [] },
        };
      });
      global.fetch = mockFetch as any;

      const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
      await assert.rejects(
        source.initialize(),
        (error: any) => {
          assert.strictEqual(error.code, 'graph_source_unavailable');
          assert.strictEqual(error.entityType, 'person');
          assert.match(error.message, /record at index 0 did not include an object payload/);
          return true;
        },
      );
      assert.deepStrictEqual(await source.getPeople(), []);
    });

    it('should abort an in-flight request when total initialization exceeds its deadline', async () => {
      const mockTokenManager = {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;
      const signals: AbortSignal[] = [];
      const mockFetch = mock.fn(async (_url: string, options: RequestInit) => {
        const signal = options.signal as AbortSignal;
        signals.push(signal);
        await new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
        throw new Error('unreachable');
      });
      global.fetch = mockFetch as any;

      const source = new GraphAPISource(
        'http://localhost:31013',
        mockTokenManager,
        undefined,
        { initializeTimeoutMs: 20, fetchTimeoutMs: 1_000 },
      );
      await assert.rejects(
        source.initialize(),
        (error: any) => {
          assert.strictEqual(error.code, 'graph_source_timeout');
          assert.match(error.message, /Graph index initialization timed out after 20ms/);
          return true;
        },
      );
      assert.strictEqual(signals.length, 1);
      assert.strictEqual(signals[0].aborted, true);
    });

    it('should abort response consumption when an individual request exceeds its deadline', async () => {
      const mockTokenManager = {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;
      const signals: AbortSignal[] = [];
      const mockFetch = mock.fn(async (_url: string, options: RequestInit) => {
        const signal = options.signal as AbortSignal;
        signals.push(signal);
        return {
          ok: true,
          status: 200,
          json: async () => await new Promise<never>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
        };
      });
      global.fetch = mockFetch as any;

      const source = new GraphAPISource(
        'http://localhost:31013',
        mockTokenManager,
        undefined,
        { initializeTimeoutMs: 1_000, fetchTimeoutMs: 20 },
      );
      await assert.rejects(
        source.initialize(),
        (error: any) => {
          assert.strictEqual(error.code, 'graph_source_timeout');
          assert.match(error.message, /Graph API request timed out after 20ms/);
          return true;
        },
      );
      assert.strictEqual(signals.length, 1);
      assert.strictEqual(signals[0].aborted, true);
    });

    it('should handle 401 and refresh token', async () => {
      let tokenCallCount = 0;
      const mockTokenManager = {
        getToken: mock.fn(async () => {
          tokenCallCount++;
          return tokenCallCount === 1 ? 'expired-token' : 'new-token';
        }),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;

      let fetchCallCount = 0;
      const mockFetch = mock.fn(async () => {
        fetchCallCount++;
        if (fetchCallCount === 1) {
          return {
            ok: false,
            status: 401,
          };
        } else {
          return {
            ok: true,
            status: 200,
            json: async () => ({ entities: [] }),
          };
        }
      });

      global.fetch = mockFetch as any;

      const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
      await source.initialize();

      // Verify refresh was called
      assert.strictEqual((mockTokenManager.refresh as any).mock.callCount(), 1);
      // Verify retry succeeded for the first entity type, then continued with remaining types.
      assert.strictEqual(mockFetch.mock.callCount(), getGraphFetchTypes().length + GRAPH_ALIAS_TYPES.length + 1);
    });

    it('loads legacy alias rows as canonical aliases without duplicating org/person lists', async () => {
      const mockTokenManager = {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;
      const mockFetch = mock.fn(async (url: string) => {
        if (String(url).includes('/api/info/graph/edges')) return { ok: true, status: 200, json: async () => ({ records: [] }) };
        const type = new URL(url).searchParams.get('type');
        const entities = type === 'org' ? [{
          entity_id: 'contoso', entity_type: 'org', payload: { org_id: 'contoso', name: 'Contoso', aliases: ['サンプル推進機構'] }
        }] : type === 'person' ? [{
          entity_id: 'per_canonical', entity_type: 'person', payload: { name: '青木 遥' }
        }] : type === 'org_alias' ? [{
          entity_id: 'org_contoso', entity_type: 'org_alias', payload: { canonical_entity_id: 'contoso' },
        }, {
          entity_id: 'org_contoso_retired', entity_type: 'org_alias', lifecycle_status: 'retired', payload: { canonical_entity_id: 'contoso' },
        }, {
          entity_id: 'org_contoso_superseded', entity_type: 'org_alias', lifecycle_state: 'superseded', payload: { canonical_entity_id: 'contoso' },
        }] : type === 'person_alias' ? [{
          entity_id: 'per_legacy', entity_type: 'person_alias', payload: { canonical_entity_id: 'per_canonical' },
        }, {
          entity_id: 'per_retired', entity_type: 'person_alias', lifecycle_status: 'retired', payload: { canonical_entity_id: 'per_canonical' },
        }, {
          entity_id: 'per_superseded', entity_type: 'person_alias', lifecycle_state: 'superseded', payload: { canonical_entity_id: 'per_canonical' },
        }] : [];
        return { ok: true, status: 200, json: async () => ({ entities }) };
      });
      global.fetch = mockFetch as any;

      const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
      await source.initialize();

      const orgs = await source.getOrganizations();
      const people = await source.getPeople();
      assert.strictEqual(orgs.length, 1);
      assert.deepStrictEqual(orgs[0].aliases, ['サンプル推進機構', 'org_contoso']);
      assert.strictEqual(people.length, 1);
      assert.deepStrictEqual(people[0].aliases, ['per_legacy']);
    });

    it('does not merge inactive canonical or retired/superseded alias pointers', () => {
      const merged = mergeGraphAliasPointers([
        { entity_id: 'per_active', entity_type: 'person', payload: { name: 'Active' } },
        { entity_id: 'per_inactive', entity_type: 'person', payload: { name: 'Inactive', status: 'inactive' } },
      ], [
        { entity_id: 'per_active_alias', entity_type: 'person_alias', payload: { canonical_entity_id: 'per_active' } },
        { entity_id: 'per_retired', entity_type: 'person_alias', lifecycle_status: 'retired', payload: { canonical_entity_id: 'per_active' } },
        { entity_id: 'per_superseded', entity_type: 'person_alias', lifecycle_state: 'superseded', payload: { canonical_entity_id: 'per_active' } },
        { entity_id: 'per_inactive_alias', entity_type: 'person_alias', payload: { canonical_entity_id: 'per_inactive' } },
      ]);

      assert.deepStrictEqual(merged[0].payload.aliases, ['per_active_alias']);
      assert.equal(merged[1].payload.aliases, undefined);
    });

    it('SPEC-brainbase-mcp-core-ontology INV-3 S-2: should fetch raci from raci_assignment storage type', async () => {
      const mockTokenManager = {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;
      const requestedTypes: string[] = [];
      const mockFetch = mock.fn(async (url: string) => {
        const type = new URL(url).searchParams.get('type') || '';
        requestedTypes.push(type);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            entities: type === 'raci_assignment' ? [{
              entity_id: 'raci_example-company',
              entity_type: 'raci_assignment',
              payload: { org_id: 'example-company', name: 'Example Company', products: ['Brainbase'] },
            }] : [],
          }),
        };
      });
      global.fetch = mockFetch as any;

      const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
      await source.initialize();
      const racis = await source.getRACIs();

      assert.ok(requestedTypes.includes('raci_assignment'));
      assert.strictEqual(racis.length, 1);
      assert.strictEqual(racis[0].type, 'raci');
      assert.strictEqual(racis[0].id, 'raci_example-company');
      assert.strictEqual(racis[0].org_id, 'example-company');
      assert.deepStrictEqual(racis[0].products, ['Brainbase']);
    });

    it('keeps unique record ids for multiple active RACI entities sharing the same org_id and preserves org_id lookup compatibility', async () => {
      const mockTokenManager = {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;
      const raciRows = [
        {
          entity_id: 'rac_acme_core',
          entity_type: 'raci_assignment',
          lifecycle_status: 'active',
          payload: { org_id: 'org_acme', name: 'Acme Core RACI', role_code: 'A', authority_scope: 'core delivery' },
        },
        {
          entity_id: 'rac_acme_ops',
          entity_type: 'raci_assignment',
          lifecycle_status: 'active',
          payload: { org_id: 'org_acme', name: 'Acme Ops RACI', role_code: 'R', authority_scope: 'operations' },
        },
        {
          entity_id: 'rac_acme_sales',
          entity_type: 'raci_assignment',
          lifecycle_status: 'active',
          payload: { org_id: 'org_acme', name: 'Acme Sales RACI', role_code: 'C', authority_scope: 'sales handoff' },
        },
        {
          entity_id: 'rac_beta_main',
          entity_type: 'raci_assignment',
          lifecycle_status: 'active',
          payload: { org_id: 'org_beta', name: 'Beta Main RACI' },
        },
        {
          entity_id: 'rac_gamma_standalone',
          entity_type: 'raci_assignment',
          lifecycle_status: 'active',
          payload: { name: 'Gamma Standalone RACI' },
        },
      ];
      const orgRows = [
        { entity_id: 'org_acme', entity_type: 'org', lifecycle_status: 'active', payload: { org_id: 'org_acme', name: 'Acme Corp' } },
        { entity_id: 'org_beta', entity_type: 'org', lifecycle_status: 'active', payload: { org_id: 'org_beta', name: 'Beta Corp' } },
      ];
      const mockFetch = mock.fn(async (url: string) => {
        if (String(url).includes('/api/info/graph/edges')) {
          return { ok: true, status: 200, json: async () => ({ records: [] }) };
        }
        const type = new URL(url).searchParams.get('type') || '';
        const entities = type === 'raci_assignment' ? raciRows : type === 'org' ? orgRows : [];
        return { ok: true, status: 200, json: async () => ({ entities }) };
      });
      global.fetch = mockFetch as any;

      const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
      const index = await buildIndex(source);

      const racis = await source.getRACIs();
      assert.deepStrictEqual(
        racis.map(r => [r.id, r.org_id]),
        [
          ['rac_acme_core', 'org_acme'],
          ['rac_acme_ops', 'org_acme'],
          ['rac_acme_sales', 'org_acme'],
          ['rac_beta_main', 'org_beta'],
          ['rac_gamma_standalone', 'rac_gamma_standalone'],
        ],
      );

      const listed = getEntitiesByType(index, 'raci');
      assert.strictEqual(listed.length, 5);
      assert.deepStrictEqual(
        listed.map(r => r.id).sort(),
        ['rac_acme_core', 'rac_acme_ops', 'rac_acme_sales', 'rac_beta_main', 'rac_gamma_standalone'],
      );

      // Direct lookup by entity_id works for every RACI record.
      assert.strictEqual(getEntity(index, 'raci', 'rac_acme_core')?.id, 'rac_acme_core');
      assert.strictEqual(getEntity(index, 'raci', 'rac_acme_ops')?.id, 'rac_acme_ops');
      assert.strictEqual(getEntity(index, 'raci', 'rac_acme_sales')?.id, 'rac_acme_sales');
      assert.strictEqual(getEntity(index, 'raci', 'rac_beta_main')?.id, 'rac_beta_main');
      assert.strictEqual(getEntity(index, 'raci', 'rac_gamma_standalone')?.id, 'rac_gamma_standalone');

      // Backward-compatible lookup by org_id resolves when unique and stays ambiguous when multiple active RACIs share org_id.
      assert.strictEqual(getEntity(index, 'raci', 'org_beta')?.id, 'rac_beta_main');
      assert.strictEqual(getEntity(index, 'raci', 'org_acme'), undefined);

      // resolve_entity returns all active RACIs for a shared org_id in deterministic order.
      const resolvedBySharedOrg = resolveEntities(index, { query: 'org_acme', types: ['raci'] });
      assert.deepStrictEqual(
        resolvedBySharedOrg.candidates.map(c => c.entity_id),
        ['rac_acme_core', 'rac_acme_ops', 'rac_acme_sales'],
      );
      assert.ok(resolvedBySharedOrg.candidates.every(c => c.matched_fields.includes('org_id')));

      // resolve_entity also resolves a single org_id RACI and an individual record by entity_id.
      const resolvedBySingleOrg = resolveEntities(index, { query: 'org_beta', types: ['raci'] });
      assert.deepStrictEqual(resolvedBySingleOrg.candidates.map(c => c.entity_id), ['rac_beta_main']);

      const resolvedByEntityId = resolveEntities(index, { query: 'rac_acme_ops', types: ['raci'] });
      assert.deepStrictEqual(resolvedByEntityId.candidates.map(c => c.entity_id), ['rac_acme_ops']);
      assert.ok(resolvedByEntityId.candidates[0]?.matched_fields.includes('id'));

      // getContextForTopic collects all RACIs belonging to an org.
      const acmeContext = getContextForTopic(index, 'org_acme');
      assert.strictEqual(acmeContext.primary?.id, 'org_acme');
      assert.deepStrictEqual(
        acmeContext.related.filter(e => e.type === 'raci').map(e => e.id).sort(),
        ['rac_acme_core', 'rac_acme_ops', 'rac_acme_sales'],
      );

      // Safe fallback when entity_id is empty: uses payload.org_id.
      const fallbackRaci = source.convertEntity({
        entity_id: '   ',
        entity_type: 'raci_assignment',
        payload: { org_id: 'org_fallback', name: 'Fallback RACI' },
      });
      assert.strictEqual(fallbackRaci.id, 'org_fallback');
      assert.strictEqual((fallbackRaci as { org_id?: string }).org_id, 'org_fallback');
    });
  });

  describe('getBrands', () => {
    it('SPEC-brainbase-mcp-core-ontology INV-2 S-1: should return brand core entities', async () => {
      const mockTokenManager = {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;
      const mockFetch = mock.fn(async (url: string) => {
        const type = new URL(url).searchParams.get('type');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            entities: type === 'brand' ? [{
              entity_id: 'brand_contoso',
              entity_type: 'brand',
              payload: { name: 'Contoso Brand Guide', aliases: ['Contoso'], markdown: 'Contosoの語り方と約束。' },
            }] : [],
          }),
        };
      });
      global.fetch = mockFetch as any;

      const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
      await source.initialize();
      const brands = await source.getBrands();

      assert.strictEqual(brands.length, 1);
      assert.strictEqual(brands[0].type, 'brand');
      assert.strictEqual(brands[0].name, 'Contoso Brand Guide');
      assert.deepStrictEqual(brands[0].aliases, ['Contoso']);
      assert.strictEqual(brands[0].content, 'Contosoの語り方と約束。');
    });
  });

  describe('getProjects', () => {
    it('should return projects filtered by project codes', async () => {
      const mockTokenManager = {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;

      const mockFetch = mock.fn(async (url: string) => {
        const type = new URL(url).searchParams.get('type');
        return {
          ok: true,
          json: async () => ({
            entities: type === 'project' ? [
              {
                entity_id: 'prj_001',
                entity_type: 'project',
                project_code: 'brainbase',
                payload: {
                  code: 'brainbase-customer-delivery',
                  name: 'brainbase Project',
                  aliases: ['ブレインベース'],
                },
              },
              {
                entity_id: 'prj_002',
                entity_type: 'project',
                project_code: 'example-project',
                payload: {
                  code: 'example-project-beta-release',
                  name: 'example-project Project',
                },
              },
              {
                entity_id: 'prj_003',
                entity_type: 'project',
                project_code: 'other',
                payload: {
                  code: 'other-customer-delivery',
                  name: 'Other Project',
                },
              },
            ] : [],
          }),
        };
      });

      global.fetch = mockFetch as any;

      const source = new GraphAPISource('http://localhost:31013', mockTokenManager, ['brainbase', 'example-project']);
      const index = await buildIndex(source);
      const projects = [...index.projects.values()];

      // Should filter out 'other' project
      assert.strictEqual(projects.length, 2);
      assert.strictEqual(projects[0].id, 'brainbase-customer-delivery');
      assert.deepStrictEqual(projects[0].aliases, ['ブレインベース']);
      assert.deepStrictEqual(projects[1].aliases, []);
      assert.strictEqual(projects[1].id, 'example-project-beta-release');

      const resolved = resolveEntities(index, { query: 'ブレインベース', types: ['project'] });
      assert.strictEqual(resolved.candidates[0]?.entity_id, 'prj_001');
      assert.ok(resolved.candidates[0]?.matched_fields.includes('aliases'));
    });
  });

  describe('getDecisions', () => {
    it('should return decisions with correct format', async () => {
      const mockTokenManager = {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;

      const mockFetch = mock.fn(async (url: string) => {
        const type = new URL(url).searchParams.get('type');
        return {
          ok: true,
          json: async () => ({
            entities: type === 'decision' ? [
              {
                entity_id: 'dec_001',
                entity_type: 'decision',
                payload: {
                  decision_id: 'dec_001',
                  title: 'brainbase MCPのDecision統合',
                  content: 'Graph SSOT APIにDecision entity typeを追加する',
                  decided_at: '2026-02-07T09:00:00Z',
                  decider: '青木遥',
                  project_id: 'brainbase',
                  status: 'decided',
                  tags: ['tech', 'architecture'],
                },
                updated_at: '2026-02-07T10:00:00Z',
              },
            ] : [],
          }),
        };
      });

      global.fetch = mockFetch as any;

      const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
      await source.initialize();

      const decisions = await source.getDecisions();

      assert.strictEqual(decisions.length, 1);
      assert.strictEqual(decisions[0].type, 'decision');
      assert.strictEqual(decisions[0].decision_id, 'dec_001');
      assert.strictEqual(decisions[0].title, 'brainbase MCPのDecision統合');
      assert.strictEqual(decisions[0].decider, '青木遥');
      assert.strictEqual(decisions[0].project_id, 'brainbase');
      assert.strictEqual(decisions[0].status, 'decided');
      assert.deepStrictEqual(decisions[0].tags, ['tech', 'architecture']);
    });

    it('preserves payload.review_promise on converted decisions and handles null or omitted safely', () => {
      const source = new GraphAPISource('http://localhost:31013', {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider);

      const withPromise = source.convertEntity({
        entity_id: 'dec_sample_review',
        entity_type: 'decision',
        project_code: 'brainbase',
        payload: {
          title: '検索プレビューを試験環境で運用し、2週間後に継続を判断する',
          statement: '検索プレビューを試験環境で運用し、2週間後に継続を判断する',
          rationale: '公開前に検索の応答時間を測るため',
          status: 'decided',
          review_promise: {
            review_at: '2026-12-08',
            revisit_when: 'タイムアウトが5件発生した時点または2週間後',
            owner: 'per_example_reviewer',
            success_metric: '95%以上の検索が2秒以内に完了',
          },
        },
      });
      assert.strictEqual(withPromise.type, 'decision');
      assert.deepStrictEqual(withPromise.review_promise, {
        review_at: '2026-12-08',
        revisit_when: 'タイムアウトが5件発生した時点または2週間後',
        owner: 'per_example_reviewer',
        success_metric: '95%以上の検索が2秒以内に完了',
      });

      const withNullPromise = source.convertEntity({
        entity_id: 'dec_null_promise',
        entity_type: 'decision',
        payload: { title: 'Null promise', statement: 'Body', review_promise: null },
      });
      assert.strictEqual(withNullPromise.type, 'decision');
      assert.strictEqual('review_promise' in withNullPromise, false);

      const withoutPromise = source.convertEntity({
        entity_id: 'dec_no_promise',
        entity_type: 'decision',
        payload: { title: 'Legacy decision', statement: 'Body' },
      });
      assert.strictEqual(withoutPromise.type, 'decision');
      assert.strictEqual('review_promise' in withoutPromise, false);
    });
  });

  describe('getPhilosophyContext', () => {
    it('should fetch philosophy context from Graph context API', async () => {
      const mockTokenManager = {
        getToken: mock.fn(async () => 'mock-token'),
        refresh: mock.fn(async () => {}),
      } as unknown as TokenProvider;

      const mockFetch = mock.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          philosophy_context: {
            mode: 'graph_operation_context',
            project_code: 'brainbase',
            scope: 'crm',
            prompt_block: 'Brainbase Philosophy Context\nScope: crm',
            applied_ids: ['phi_push_case_center'],
          },
        }),
      }));
      global.fetch = mockFetch as any;

      const source = new GraphAPISource('http://localhost:31013', mockTokenManager);
      const context = await source.getPhilosophyContext({
        projectCode: 'brainbase',
        scope: 'crm',
        objectType: 'push_case',
        operation: 'write',
        maxRecommended: 4,
      });

      assert.strictEqual(context.prompt_block, 'Brainbase Philosophy Context\nScope: crm');
      const [url, options] = mockFetch.mock.calls[0].arguments;
      assert.strictEqual(
        url,
        'http://localhost:31013/api/info/context?project=brainbase&types=project&includePhilosophy=true&scope=crm&objectType=push_case&operation=write&maxRecommended=4'
      );
      assert.strictEqual(options.headers['Authorization'], 'Bearer mock-token');
      assert.strictEqual(options.headers['x-brainbase-role'], undefined);
      assert.strictEqual(options.headers['x-brainbase-projects'], undefined);
    });
  });
});

// Graph returns entities ordered by entity_id, so a superseded record whose id
// sorts after the canonical one reaches the index last. These fixtures mirror
// two synthetic merges with opposite ordering.
const GRAPH_ENTITIES: Record<string, unknown[]> = {
  org: [
    {
      entity_id: 'example-org', entity_type: 'org', lifecycle_status: 'active',
      payload: { org_id: 'example-org', name: '株式会社SampleCo', aliases: ['SampleCo', 'サンプル社', 'org_example-org'] },
    },
    {
      entity_id: 'org_example-org', entity_type: 'org', lifecycle_status: 'superseded',
      payload: { org_id: 'example-org', name: '株式会社SampleCo', aliases: ['SampleCo', 'サンプル社'], canonical_entity_id: 'example-org' },
    },
    {
      entity_id: 'org_old_trading', entity_type: 'org', lifecycle_status: 'retired',
      payload: { org_id: 'old-trading', name: '旧商事', aliases: [] },
    },
    {
      entity_id: 'org_merged_trading', entity_type: 'org', lifecycle_status: 'merged',
      payload: { org_id: 'merged-trading', name: '統合前商事', aliases: [] },
    },
    {
      entity_id: 'organization_example-company', entity_type: 'org', lifecycle_status: 'superseded',
      payload: { name: 'Example Company', aliases: ['ExampleCo'], canonical_entity_id: 'example-company' },
    },
    {
      entity_id: 'example-company', entity_type: 'org', lifecycle_status: 'active',
      payload: { org_id: 'example-company', name: 'Example Company', aliases: ['ExampleCo', 'organization_example-company'] },
    },
  ],
  person: [
    {
      entity_id: 'per_tanaka', entity_type: 'person', lifecycle_status: 'active',
      payload: { name: '田中 一郎', aliases: [] },
    },
    {
      // The canonical person does not list this id as an alias; only canonical_entity_id points back.
      entity_id: 'per_tanaka_legacy', entity_type: 'person', lifecycle_status: 'superseded',
      payload: { name: '田中 一郎', aliases: [], canonical_entity_id: 'per_tanaka' },
    },
  ],
  customer: [
    {
      entity_id: 'cus_sample_customer', entity_type: 'customer', lifecycle_status: 'active',
      payload: { customer_id: 'sample_customer', name: '株式会社例示顧客', status: 'active' },
    },
    {
      entity_id: 'cus_sample_customer_dup', entity_type: 'customer', lifecycle_status: 'superseded',
      payload: { customer_id: 'sample_customer', name: '株式会社例示顧客', status: 'active', canonical_entity_id: 'cus_sample_customer' },
    },
  ],
  partner: [
    {
      entity_id: 'ptn_sample_partner', entity_type: 'partner', lifecycle_status: 'active',
      payload: { name: '例示パートナー', aliases: [] },
    },
    {
      entity_id: 'ptn_sample_partner_old', entity_type: 'partner', lifecycle_status: 'superseded',
      payload: { name: '例示パートナー', aliases: [], canonical_entity_id: 'ptn_sample_partner' },
    },
  ],
};

const originalLifecycleFetch = global.fetch;

async function buildFixtureIndex() {
  global.fetch = mock.fn(async (url: string) => {
    if (String(url).includes('/api/info/graph/edges')) return { ok: true, status: 200, json: async () => ({ records: [] }) };
    const type = new URL(url).searchParams.get('type') || '';
    return { ok: true, json: async () => ({ entities: GRAPH_ENTITIES[type] ?? [] }) };
  }) as unknown as typeof fetch;
  const source = new GraphAPISource('http://localhost:31013', {
    getToken: mock.fn(async () => 'mock-token'),
    refresh: mock.fn(async () => {}),
  } as unknown as TokenProvider);
  return buildIndex(source);
}

const graphIds = (entities: Array<{ graph_entity_id?: string; id: string }>) =>
  entities.map(entity => entity.graph_entity_id || entity.id).sort();

describe('entity index lifecycle', () => {
  afterEach(() => {
    global.fetch = originalLifecycleFetch;
  });

  it('keeps the active org when a superseded org shares its org_id', async () => {
    const index = await buildFixtureIndex();
    assert.strictEqual(index.orgs.get('example-org')?.graph_entity_id, 'example-org');
    assert.strictEqual(index.orgs.get('example-org')?.lifecycle_status, 'active');
  });

  it('keeps the active customer when a superseded customer shares its customer_id', async () => {
    const index = await buildFixtureIndex();
    assert.deepStrictEqual(graphIds(getEntitiesByType(index, 'customer')), ['cus_sample_customer']);
  });

  it('lists only active records for org, person, customer, and partner', async () => {
    const index = await buildFixtureIndex();
    assert.deepStrictEqual(graphIds(getEntitiesByType(index, 'org')), ['example-company', 'example-org']);
    assert.deepStrictEqual(graphIds(getEntitiesByType(index, 'person')), ['per_tanaka']);
    assert.deepStrictEqual(graphIds(getEntitiesByType(index, 'customer')), ['cus_sample_customer']);
    assert.deepStrictEqual(graphIds(getEntitiesByType(index, 'partner')), ['ptn_sample_partner']);
  });

  it('never returns superseded, merged, or retired records from resolve_entity or search', async () => {
    const index = await buildFixtureIndex();
    const cases: Array<[string, string, string[]]> = [
      ['SampleCo', 'org', ['example-org']],
      ['ExampleCo', 'org', ['example-company']],
      ['旧商事', 'org', []],
      ['統合前商事', 'org', []],
      ['田中 一郎', 'person', ['per_tanaka']],
      ['例示顧客', 'customer', ['cus_sample_customer']],
      ['例示パートナー', 'partner', ['ptn_sample_partner']],
    ];
    for (const [query, type, expected] of cases) {
      const result = resolveEntities(index, { query, types: [type] });
      assert.deepStrictEqual(result.candidates.map(candidate => candidate.entity_id).sort(), expected, `${type}:${query}`);
    }
    assert.deepStrictEqual(graphIds(searchEntities(index, 'SampleCo')), ['example-org']);
    assert.strictEqual(resolveOrgId(index, 'old-trading'), undefined);
  });

  it('leads a superseded id to the canonical_entity_id record', async () => {
    const index = await buildFixtureIndex();
    assert.strictEqual(getEntity(index, 'org', 'org_example-org')?.graph_entity_id, 'example-org');
    assert.strictEqual(getEntity(index, 'org', 'organization_example-company')?.graph_entity_id, 'example-company');
    assert.strictEqual(getEntity(index, 'person', 'per_tanaka_legacy')?.graph_entity_id, 'per_tanaka');
    assert.strictEqual(getEntity(index, 'customer', 'cus_sample_customer_dup')?.graph_entity_id, 'cus_sample_customer');
    assert.strictEqual(getEntity(index, 'partner', 'ptn_sample_partner_old')?.graph_entity_id, 'ptn_sample_partner');
    assert.strictEqual(getEntity(index, 'org', 'org_old_trading'), undefined);
  });
});

// UNS-28: bounded initialization cache contract (also run by MCP server CI).
{

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; mock.restoreAll(); });
const queries = getGraphFetchTypes().length + GRAPH_ALIAS_TYPES.length;

function fixture() {
  let credential = 'principal-a-tenant-a';
  let fail = false;
  const fetcher = mock.fn(async (input: string | URL | Request) => {
    if (fail) return new Response('', { status: 503 });
    const type = new URL(String(input)).searchParams.get('type');
    return Response.json({ entities: type === 'project' ? [{
      entity_id: 'project_test', entity_type: 'project',
      payload: { code: 'test', name: credential },
    }] : [] });
  });
  globalThis.fetch = fetcher as typeof fetch;
  const source = new GraphAPISource('https://example.invalid', {
    getToken: async () => credential,
  });
  return { source, fetcher, token: (value: string) => { credential = value; },
    fail: (value: boolean) => { fail = value; } };
}

it('coalesces 20 simultaneous calls and serves a warm snapshot without list reads', async () => {
  const { source, fetcher } = fixture();
  await Promise.all(Array.from({ length: 20 }, () => source.initialize()));
  assert.equal(fetcher.mock.callCount(), queries);
  await source.initialize();
  assert.equal(fetcher.mock.callCount(), queries);
  for (const call of fetcher.mock.calls) {
    assert.equal(new URL(String(call.arguments[0])).searchParams.get('limit'), '500');
  }
  console.log(`UNS-28 queries: cold=${queries}; warm=0; concurrent20 before=${20 * queries} after=${queries}`);
});

it('coalesces distinct source instances sharing a provider, but isolates other providers', async () => {
  const f = fixture();
  const provider = { getToken: async () => 'shared-principal-tenant' };
  const first = new GraphAPISource('https://example.invalid', provider);
  const second = new GraphAPISource('https://example.invalid', provider);
  await Promise.all([first.initialize(), second.initialize()]);
  assert.equal(f.fetcher.mock.callCount(), queries);
  const separate = new GraphAPISource('https://example.invalid', {
    getToken: async () => 'shared-principal-tenant',
  });
  await separate.initialize();
  assert.equal(f.fetcher.mock.callCount(), queries * 2);
});

it('isolates principals and tenants and restores only the matching credential snapshot', async () => {
  const f = fixture();
  await f.source.initialize();
  f.token('principal-b-tenant-a');
  await f.source.initialize();
  assert.equal((await f.source.getProjects())[0].name, 'principal-b-tenant-a');
  f.token('principal-a-tenant-b');
  await f.source.initialize();
  assert.equal((await f.source.getProjects())[0].name, 'principal-a-tenant-b');
  f.token('principal-a-tenant-a');
  await f.source.initialize();
  assert.equal((await f.source.getProjects())[0].name, 'principal-a-tenant-a');
  assert.equal(f.fetcher.mock.callCount(), queries * 3);
});

it('does not cache refreshed principal data under the previous credential', async () => {
  let credential = 'old-principal';
  let calls = 0;
  const provider = {
    getToken: async () => credential,
    refresh: async () => { credential = 'new-principal'; },
  };
  globalThis.fetch = (async (input: string | URL | Request, options?: RequestInit) => {
    calls++;
    const token = new Headers(options?.headers).get('Authorization');
    if (token === 'Bearer old-principal') return new Response('', { status: 401 });
    const type = new URL(String(input)).searchParams.get('type');
    return Response.json({ entities: type === 'project' ? [{
      entity_id: 'project_test', entity_type: 'project',
      payload: { code: 'test', name: 'new-principal' },
    }] : [] });
  }) as typeof fetch;
  const source = new GraphAPISource('https://example.invalid', provider);
  await source.initialize();
  assert.equal((await source.getProjects())[0].name, 'new-principal');
  const coldCalls = calls;
  credential = 'old-principal';
  provider.refresh = async () => { throw new Error('refresh denied'); };
  await assert.rejects(source.initialize(), /refresh denied/);
  assert.equal(calls, coldCalls + 1);
});

for (const rejectedType of [getGraphFetchTypes()[2], GRAPH_ALIAS_TYPES[0]]) {
  it(`restarts the whole snapshot after a mid-snapshot 401 at ${rejectedType}`, async () => {
    let credential = 'old-principal';
    const provider = {
      getToken: async () => credential,
      refresh: mock.fn(async () => { credential = 'new-principal'; }),
    };
    const newTypes: string[] = [];
    globalThis.fetch = async (input, options) => {
      if (String(input).includes('/api/info/graph/edges')) return Response.json({ records: [] });
      const type = new URL(String(input)).searchParams.get('type')!;
      const old = new Headers(options?.headers).get('Authorization') === 'Bearer old-principal';
      if (old && type === rejectedType) return new Response('', { status: 401 });
      if (!old) newTypes.push(type);
      return Response.json({ entities: GRAPH_ALIAS_TYPES.includes(type) ? [] : [{
        entity_id: `${type}_${old ? 'old' : 'new'}`, entity_type: type,
        payload: { name: old ? 'old-principal' : 'new-principal' },
      }] });
    };
    const source = new GraphAPISource('https://example.invalid', provider);
    await source.initialize();
    const entities = [...await source.getProjects(), ...await source.getPeople()];
    assert.ok(entities.length > 0);
    assert.ok(entities.every(entity => entity.name === 'new-principal'));
    assert.deepEqual(newTypes, [...getGraphFetchTypes(), ...GRAPH_ALIAS_TYPES]);
    assert.equal(provider.refresh.mock.callCount(), 1);
  });
}

it('partitions effective project scope and clearance headers', async () => {
  const f = fixture();
  const previous = process.env.BRAINBASE_PROJECTS;
  try {
    process.env.BRAINBASE_PROJECTS = 'scope-a';
    await f.source.initialize();
    process.env.BRAINBASE_PROJECTS = 'scope-b';
    await f.source.initialize();
    assert.equal(f.fetcher.mock.callCount(), queries * 2);
  } finally {
    if (previous === undefined) delete process.env.BRAINBASE_PROJECTS;
    else process.env.BRAINBASE_PROJECTS = previous;
  }
});

it('expires after 60 seconds without extending TTL on a hit', async () => {
  let now = 1_000;
  mock.method(Date, 'now', () => now);
  const f = fixture();
  await f.source.initialize();
  now += 59_999;
  await f.source.initialize();
  assert.equal(f.fetcher.mock.callCount(), queries);
  now += 1;
  await f.source.initialize();
  assert.equal(f.fetcher.mock.callCount(), queries * 2);
});

it('retries a failed coalesced snapshot and never caches partial data', async () => {
  const f = fixture();
  f.fail(true);
  const results = await Promise.allSettled([f.source.initialize(), f.source.initialize()]);
  assert.ok(results.every(r => r.status === 'rejected'));
  assert.equal(f.fetcher.mock.callCount(), 1);
  assert.deepEqual(await f.source.getProjects(), []);
  f.fail(false);
  await f.source.initialize();
  assert.equal(f.fetcher.mock.callCount(), 1 + queries);
});

it('bounds retained scopes at 64 and evicts the oldest', async () => {
  const f = fixture();
  for (let i = 0; i < 65; i++) {
    f.token(`scope-${i}`);
    await f.source.initialize();
  }
  f.token('scope-64');
  await f.source.initialize();
  assert.equal(f.fetcher.mock.callCount(), queries * 65);
  f.token('scope-0');
  await f.source.initialize();
  assert.equal(f.fetcher.mock.callCount(), queries * 66);
});

it('copies cached data before publishing so consumer mutation does not corrupt it', async () => {
  const f = fixture();
  await f.source.initialize();
  // Deliberately mutate the published snapshot to exercise the isolation boundary.
  (f.source as any).entities[0].payload.name = 'mutated';
  await f.source.initialize();
  assert.equal((await f.source.getProjects())[0].name, 'principal-a-tenant-a');
  assert.equal(f.fetcher.mock.callCount(), queries);
});

it('does not retain a snapshot when the fetch deadline aborts its body', async () => {
  let stall = true;
  let calls = 0;
  globalThis.fetch = (async (_url: unknown, options: RequestInit) => {
    calls++;
    return {
      ok: true,
      json: () => stall ? new Promise((_resolve, reject) => {
        options.signal!.addEventListener('abort', () => reject(options.signal!.reason), { once: true });
      }) : Promise.resolve({ entities: [] }),
    };
  }) as typeof fetch;
  const source = new GraphAPISource('https://example.invalid', {
    getToken: async () => 'deadline-scope',
  }, undefined, { fetchTimeoutMs: 10, initializeTimeoutMs: 100 });
  // A real HTTP request keeps the event loop alive; this stub needs its own handle.
  const keepAlive = setInterval(() => {}, 1000);
  try {
    await assert.rejects(source.initialize(), (error: any) => error.code === 'graph_source_timeout');
    stall = false;
    await source.initialize();
    assert.equal(calls, queries + 1);
  } finally {
    clearInterval(keepAlive);
  }
});
}
