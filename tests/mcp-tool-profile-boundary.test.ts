import { describe, expect, it } from 'vitest';
import { isMeetingMinutesTool, toolInVerifiedBotMcpProfile } from '../src/tools/mcp-tool-profile.js';

describe('isMeetingMinutesTool', () => {
  it.each([
    ['brainbase_list_meetings', true],
    ['brainbase_get_meeting_minutes', true],
    ['brainbase_list_meetings_extra', false],
    ['get_meeting_minutes', false],
    ['brainbase_get_meeting_minutes ', false],
  ] as const)('matches the exact tool name %j', (name, expected) => {
    expect(isMeetingMinutesTool(name)).toBe(expected);
  });
});

describe('toolInVerifiedBotMcpProfile', () => {
  it.each([
    // Tool, bot_mcp_v1, bot_mcp_read_v1
    ['brainbase_list_meetings', true, true],
    ['brainbase_get_meeting_minutes', true, true],
    ['get_task_outcome', true, true],
    ['create_task', true, false],
    ['add_task_comment', true, false],
    ['brainbase_list_organization_knowledge', false, true],
    ['brainbase_get_organization_knowledge', false, true],
    ['register_personal_kg', false, false],
    ['brainbase_personal_kg_answer_record', false, false],
    ['brainbase_admin_read', false, false],
    ['unknown_tool', false, false],
  ] as const)('checks each profile independently for %s', (name, bot, read) => {
    expect(toolInVerifiedBotMcpProfile(name, 'bot_mcp_v1')).toBe(bot);
    expect(toolInVerifiedBotMcpProfile(name, 'bot_mcp_read_v1')).toBe(read);
  });

  it('rejects personal KG search for bot_mcp_v1', () => {
    expect(toolInVerifiedBotMcpProfile('search_personal_kg', 'bot_mcp_v1')).toBe(false);
  });

  it.each([
    'bot_mcp_v2', 'full', '', 'bot_mcp_v1 ', 'BOT_MCP_READ_V1',
    null, false, 1, ['bot_mcp_v1'], { profile: 'bot_mcp_read_v1' },
  ].map(profile => ({ profile })))('rejects invalid profile $profile even for a shared tool', ({ profile }) => {
    expect(toolInVerifiedBotMcpProfile('list_tasks', profile)).toBe(false);
  });
});
