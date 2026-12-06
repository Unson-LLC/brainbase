import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  applyMcpToolSchemaProfile,
  assertMcpToolSchemasPortable,
  normalizeMcpToolInputSchemaForPortability,
  normalizeMcpToolInputSchemaForProfile,
  resolveMcpToolSchemaProfile,
  validateMcpToolInputSchemaPortability,
  validateMcpToolSchemaPortability,
} from '../../src/mcp-tool-schema-portability.js';
import {
  createMcpHttpSchemaSessionId,
  decodeMcpHttpSchemaSessionId,
  detectMcpSchemaProfileFromClientIdentifier,
  MCP_SCHEMA_PROFILE_HEADER,
  MCP_SESSION_ID_HEADER,
  McpHttpSchemaSessionStore,
  parseExplicitMcpSchemaProfile,
  resolveHttpMcpSchemaProfile,
} from '../../src/tools/mcp-schema-compat.js';
import { agentCreateTaskTool, agentQueueTools, mcpOAuthRegistrationTools } from '../../src/tools/task-tools.js';

import { toolDefinitions } from '../../src/server.js';
import { taskTools } from '../../src/tools/task-tools.js';
import { graphMaintenanceTools, ontologyTools } from '../../src/tools/graph-maintenance-tools.js';
import { shareablePersonProfileTools } from '../../src/tools/shareable-person-profile-tools.js';
const __testing = { tools: [...toolDefinitions, ...taskTools, ...graphMaintenanceTools, ...ontologyTools, ...shareablePersonProfileTools] as Tool[] };

// 2026-11-22: Antigravity (Gemini) rejected every call because
// brainbase_onboarding_first_value.presented_sections used prefixItems without items.

// Tools that server.ts publishes only to agents or OAuth registration, through the same profile.
const agentOnlyTools: Tool[] = [
  agentCreateTaskTool, ...agentQueueTools, ...mcpOAuthRegistrationTools,
] as Tool[];
const allTools = [...__testing.tools, ...agentOnlyTools];
const asGemini = (tools: Tool[]) => tools.map((tool) => applyMcpToolSchemaProfile(tool, 'gemini'));

describe('MCP tool schemas by host profile', () => {
  it('uses the standard profile unless the launcher asks for gemini', () => {
    assert.equal(resolveMcpToolSchemaProfile({}), 'standard');
    assert.equal(resolveMcpToolSchemaProfile({ BRAINBASE_MCP_SCHEMA_PROFILE: 'openai' }), 'standard');
    assert.equal(resolveMcpToolSchemaProfile({ BRAINBASE_MCP_SCHEMA_PROFILE: ' Gemini ' }), 'gemini');
    for (const tool of allTools) {
      assert.equal(applyMcpToolSchemaProfile(tool, 'standard'), tool, tool.name);
    }
  });

  it('publishes every tool in the Gemini subset under the gemini profile without mutating originals', () => {
    const beforeSnapshot = structuredClone(allTools);
    const geminiTools = asGemini(allTools);
    assert.deepEqual(geminiTools.flatMap(validateMcpToolSchemaPortability), []);
    assert.doesNotThrow(() => assertMcpToolSchemasPortable(geminiTools));
    // Shared Tool definitions must never be mutated in place.
    assert.deepEqual(allTools, beforeSnapshot);
  });

  it('consumes canonical OSS portability normalization and validation idempotently', () => {
    const source = {
      type: 'object',
      properties: {
        sections: { type: 'array', prefixItems: [{ const: 'a' }, { const: 'b' }], minItems: 2, maxItems: 2 },
        nullable_enum: { anyOf: [{ type: 'null' }, { type: 'string', enum: ['x', 'y'] }], description: 'Target layer.' },
        closed_empty: { type: 'object', properties: {}, additionalProperties: false },
        bare_list: { type: 'array' },
      },
    } as unknown as Tool['inputSchema'];

    assert.ok(validateMcpToolInputSchemaPortability(source, 'smoke_tool').length > 0);
    const normalized = normalizeMcpToolInputSchemaForPortability(source) as {
      properties: Record<string, Record<string, unknown>>;
    };
    assert.deepEqual(validateMcpToolInputSchemaPortability(normalized, 'smoke_tool'), []);
    assert.deepEqual(normalizeMcpToolInputSchemaForPortability(normalized as Tool['inputSchema']), normalized);
    assert.deepEqual(normalized.properties.sections, {
      type: 'array',
      items: { type: 'string', enum: ['a', 'b'] },
      minItems: 2,
      maxItems: 2,
      description: 'In this order: "a", "b".',
    });
    assert.deepEqual(normalized.properties.nullable_enum, {
      type: 'string',
      nullable: true,
      description: 'Target layer. Allowed values: "x", "y". null is also accepted.',
    });
    assert.deepEqual(normalized.properties.closed_empty.additionalProperties, true);
    assert.equal(normalized.properties.closed_empty.maxProperties, 0);
    assert.deepEqual(normalized.properties.bare_list.items, { type: 'string' });

    const standardClone = normalizeMcpToolInputSchemaForProfile(source, 'standard');
    assert.deepEqual(standardClone, source);
    assert.notEqual(standardClone, source);
  });
});

describe('HTTP MCP per-request / per-session schema profile resolution', () => {
  it('parses explicit overrides and fails closed on invalid values', () => {
    assert.deepEqual(parseExplicitMcpSchemaProfile(undefined), { ok: true, profile: null });
    assert.deepEqual(parseExplicitMcpSchemaProfile(''), { ok: true, profile: null });
    assert.deepEqual(parseExplicitMcpSchemaProfile('   '), { ok: true, profile: null });
    assert.deepEqual(parseExplicitMcpSchemaProfile('gemini'), { ok: true, profile: 'gemini' });
    assert.deepEqual(parseExplicitMcpSchemaProfile(' Standard '), { ok: true, profile: 'standard' });
    assert.deepEqual(parseExplicitMcpSchemaProfile(['gemini', 'GEMINI']), { ok: true, profile: 'gemini' });
    assert.equal(parseExplicitMcpSchemaProfile('gemni').ok, false);
    assert.equal(parseExplicitMcpSchemaProfile(['gemini', 'standard']).ok, false);
  });

  it('classifies Gemini/Antigravity vs Claude/Codex client identifiers accurately', () => {
    for (const id of ['gemini', 'gemini-cli', 'GeminiCLI/0.1.0', 'google-gemini', 'antigravity', 'Antigravity/1.5.14', 'google-genai/1.0', 'vertex-ai']) {
      assert.equal(detectMcpSchemaProfileFromClientIdentifier(id), 'gemini', id);
    }
    for (const id of ['claude-code', 'claude-ai', 'claude-desktop', 'anthropic-sdk', 'codex', 'codex-cli', 'openai-codex', 'ChatGPT-User']) {
      assert.equal(detectMcpSchemaProfileFromClientIdentifier(id), 'standard', id);
    }
    for (const id of [undefined, '', 'node', 'undici', 'curl/8.7.1', 'custom-mcp-client']) {
      assert.equal(detectMcpSchemaProfileFromClientIdentifier(id), null, String(id));
    }
  });

  it('enforces precedence: query > header > initialize clientInfo / session > User-Agent > env', () => {
    const store = new McpHttpSchemaSessionStore();

    // 1. Initialize from Antigravity binds a gemini session ID even with generic User-Agent.
    const antigravityInit = resolveHttpMcpSchemaProfile({
      url: '/mcp',
      headers: { 'user-agent': 'undici' },
      body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'antigravity', version: '1.5.14' } } },
      env: {},
      sessionStore: store,
    });
    assert.equal(antigravityInit.ok, true);
    if (!antigravityInit.ok) throw new Error('unreachable');
    assert.equal(antigravityInit.profile, 'gemini');
    assert.equal(antigravityInit.source, 'initialize_client_info');
    assert.equal(antigravityInit.isInitialize, true);
    assert.ok(antigravityInit.sessionId);
    assert.equal(decodeMcpHttpSchemaSessionId(antigravityInit.sessionId), 'gemini');

    // 2. Subsequent tools/list with mcp-session-id keeps gemini profile.
    const antigravityList = resolveHttpMcpSchemaProfile({
      url: '/mcp',
      headers: { 'user-agent': 'undici', [MCP_SESSION_ID_HEADER]: antigravityInit.sessionId },
      body: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      env: {},
      sessionStore: store,
    });
    assert.equal(antigravityList.ok, true);
    if (!antigravityList.ok) throw new Error('unreachable');
    assert.equal(antigravityList.profile, 'gemini');
    assert.equal(antigravityList.source, 'session');

    // 3. Stateless multi-replica fallback: empty store still decodes stateless session ID prefix.
    const freshStore = new McpHttpSchemaSessionStore();
    const crossReplicaList = resolveHttpMcpSchemaProfile({
      url: '/mcp',
      headers: { 'user-agent': 'undici', [MCP_SESSION_ID_HEADER]: createMcpHttpSchemaSessionId('gemini') },
      body: { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
      env: {},
      sessionStore: freshStore,
    });
    assert.equal(crossReplicaList.ok, true);
    if (!crossReplicaList.ok) throw new Error('unreachable');
    assert.equal(crossReplicaList.profile, 'gemini');
    assert.equal(crossReplicaList.source, 'session');

    // 4. Recognized Claude/Codex clients stay standard even when BRAINBASE_MCP_SCHEMA_PROFILE=gemini is in env.
    const claudeInit = resolveHttpMcpSchemaProfile({
      url: '/mcp',
      headers: { 'user-agent': 'undici' },
      body: { jsonrpc: '2.0', id: 4, method: 'initialize', params: { clientInfo: { name: 'claude-code', version: '2.0' } } },
      env: { BRAINBASE_MCP_SCHEMA_PROFILE: 'gemini' },
      sessionStore: store,
    });
    assert.equal(claudeInit.ok, true);
    if (!claudeInit.ok) throw new Error('unreachable');
    assert.equal(claudeInit.profile, 'standard');
    assert.equal(claudeInit.source, 'initialize_client_info');

    // 5. Explicit header overrides session; explicit query overrides header.
    const headerOverride = resolveHttpMcpSchemaProfile({
      url: '/mcp',
      headers: { [MCP_SESSION_ID_HEADER]: antigravityInit.sessionId, [MCP_SCHEMA_PROFILE_HEADER]: 'standard' },
      body: { jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} },
      env: {},
      sessionStore: store,
    });
    assert.equal(headerOverride.ok, true);
    if (!headerOverride.ok) throw new Error('unreachable');
    assert.equal(headerOverride.profile, 'standard');
    assert.equal(headerOverride.source, 'header');

    const queryOverride = resolveHttpMcpSchemaProfile({
      url: '/mcp?schema_profile=gemini',
      headers: { [MCP_SCHEMA_PROFILE_HEADER]: 'standard' },
      body: { jsonrpc: '2.0', id: 6, method: 'tools/list', params: {} },
      env: {},
      sessionStore: store,
    });
    assert.equal(queryOverride.ok, true);
    if (!queryOverride.ok) throw new Error('unreachable');
    assert.equal(queryOverride.profile, 'gemini');
    assert.equal(queryOverride.source, 'query');

    // 6. Invalid explicit query or header fails closed.
    const badQuery = resolveHttpMcpSchemaProfile({
      url: '/mcp?schema_profile=unknown',
      headers: {},
      body: { jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} },
      env: {},
    });
    assert.equal(badQuery.ok, false);
    if (badQuery.ok) throw new Error('unreachable');
    assert.equal(badQuery.error, 'invalid_schema_profile');

    const badHeader = resolveHttpMcpSchemaProfile({
      url: '/mcp',
      headers: { [MCP_SCHEMA_PROFILE_HEADER]: 'not-a-profile' },
      body: { jsonrpc: '2.0', id: 8, method: 'tools/list', params: {} },
      env: {},
    });
    assert.equal(badHeader.ok, false);

    // 7. Stateless User-Agent detection without session ID.
    const uaGemini = resolveHttpMcpSchemaProfile({
      url: '/mcp',
      headers: { 'user-agent': 'gemini-cli/0.5.0' },
      body: { jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} },
      env: {},
    });
    assert.equal(uaGemini.ok, true);
    if (!uaGemini.ok) throw new Error('unreachable');
    assert.equal(uaGemini.profile, 'gemini');
    assert.equal(uaGemini.source, 'user_agent');
  });

  it('bounds session store capacity (LRU) and TTL expiration', () => {
    let now = 1_000;
    const store = new McpHttpSchemaSessionStore({ maxEntries: 2, ttlMs: 500, now: () => now });
    store.set('s1', 'gemini');
    now += 10;
    store.set('s2', 'standard');
    now += 10;
    // Touch s1 so s2 becomes least recently used.
    assert.equal(store.get('s1'), 'gemini');
    now += 10;
    store.set('s3', 'gemini');
    assert.equal(store.size, 2);
    assert.equal(store.get('s2'), null);
    assert.equal(store.get('s1'), 'gemini');
    assert.equal(store.get('s3'), 'gemini');

    // Expire entries past TTL.
    now += 600;
    assert.equal(store.get('s1'), null);
    store.delete('s3');
    assert.equal(store.get('s3'), null);
  });
});
