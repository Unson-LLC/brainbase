import assert from 'node:assert/strict';
import { test } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.js';
import {
  BOT_MCP_READ_ALLOWED_TOOL_NAMES,
  BOT_MCP_READ_TOOL_PROFILE,
  MCP_TOOL_CATEGORIES,
  parseMcpToolProfile,
  toolInMcpToolProfile,
  toolInVerifiedBotMcpProfile,
} from '../src/tools/mcp-tool-profile.js';

test('startup categories restrict both tools/list and tools/call', async () => {
  const server = createServer({ toolProfile: parseMcpToolProfile('core') });
  const client = new Client({ name: 'profile-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    assert.ok(tools.some(tool => tool.name === 'search'));
    assert.ok(tools.every(tool => tool.name !== 'brainbase_onboarding_first_value'));
    const hidden = await client.callTool({ name: 'brainbase_onboarding_first_value', arguments: {} });
    assert.equal(hidden.isError, true);
  } finally {
    await client.close();
    await server.close();
  }
});

test('RACI permissions and bot read tool profiles retain their host contracts', () => {
  const ops = parseMcpToolProfile('ops');
  for (const tool of ['brainbase_raci_read', 'brainbase_raci_upsert', 'brainbase_raci_revoke']) {
    assert.ok(MCP_TOOL_CATEGORIES.ops.some(name => name === tool));
    assert.equal(toolInMcpToolProfile(tool, ops), true);
    assert.equal(toolInMcpToolProfile(tool, parseMcpToolProfile('core')), false);
  }
  assert.equal(BOT_MCP_READ_TOOL_PROFILE, 'bot_mcp_read_v1');
  assert.deepEqual([...BOT_MCP_READ_ALLOWED_TOOL_NAMES], [
    'brainbase_list_organization_knowledge', 'brainbase_get_organization_knowledge',
    'brainbase_list_meetings', 'brainbase_get_meeting_minutes', 'list_tasks', 'get_task', 'get_task_outcome',
  ]);
  assert.equal(toolInVerifiedBotMcpProfile('get_task', BOT_MCP_READ_TOOL_PROFILE), true);
  assert.equal(toolInVerifiedBotMcpProfile('update_task', BOT_MCP_READ_TOOL_PROFILE), false);
  assert.equal(toolInVerifiedBotMcpProfile('search_personal_kg', BOT_MCP_READ_TOOL_PROFILE), false);
  assert.equal(toolInVerifiedBotMcpProfile('get_task', undefined), false);
  assert.throws(() => parseMcpToolProfile('unknown'), /unknown categories/);
});
