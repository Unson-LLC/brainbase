/**
 * Measure how much the optional `intent` argument adds to a tools/list surface.
 *
 * Usage:
 *   npx tsx scripts/measure-mcp-tool-intent-overhead.ts [tools-list.json]
 *
 * Without a file, the OSS stdio surface (`listBrainbaseTools`, standard
 * schema profile) is measured. With a file, it must hold a tools/list result
 * (`{ "tools": [...] }`) saved from a host, for example a staging profile.
 * The script reads only tool definitions and performs no network I/O; token
 * counts with the provider API are a separate, explicit staging step.
 */
import { readFileSync } from 'node:fs';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { MCP_TOOL_INTENT_INSTRUCTION, SEND_FEEDBACK_TOOL, withMcpToolIntentProperty } from '../src/mcp-tool-intent.js';

async function loadTools(path: string | undefined): Promise<Tool[]> {
  if (path) {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { tools?: Tool[] };
    if (!Array.isArray(parsed.tools)) throw new Error('tools-list file must contain { "tools": [...] }');
    return parsed.tools;
  }
  const { listBrainbaseTools } = await import('../src/server.js');
  return listBrainbaseTools({ schemaProfile: 'standard' });
}

const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');

const tools = await loadTools(process.argv[2]);
const before = bytes(tools);
const after = bytes(tools.map(withMcpToolIntentProperty));
console.log(JSON.stringify({
  tool_count: tools.length,
  tools_list_bytes_before: before,
  tools_list_bytes_after: after,
  intent_bytes_added: after - before,
  intent_bytes_per_tool: tools.length ? (after - before) / tools.length : 0,
  intent_ratio_percent: before ? Number((((after - before) / before) * 100).toFixed(2)) : 0,
  send_feedback_definition_bytes: bytes(SEND_FEEDBACK_TOOL),
  instruction_sentence_bytes: Buffer.byteLength(MCP_TOOL_INTENT_INSTRUCTION, 'utf8')
}, null, 2));
