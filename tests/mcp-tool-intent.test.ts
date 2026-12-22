import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  MCP_TOOL_INTENT_INSTRUCTION,
  SEND_FEEDBACK_TOOL,
  createLocalMcpServer,
  createMcpRuntimeToolProfileRegistry,
  createMcpSendFeedbackRuntimeTool,
  mcpToolCallHasIntent,
  parseMcpToolFeedbackInput,
  sanitizeMcpFreeText,
  sanitizeMcpToolIntent,
  type LocalMcpRuntimeOptions,
  type LocalMcpRuntimeTool,
  type McpToolIntentEvent
} from '../src/mcp-runtime.js';

const strictCalls: Record<string, unknown>[] = [];
const strictTool: LocalMcpRuntimeTool = {
  definition: {
    name: 'strict_echo',
    inputSchema: {
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
      additionalProperties: false
    }
  },
  handler: async (arguments_) => {
    strictCalls.push(arguments_);
    // Mirrors bot_mcp_read_v1 style validation: unknown keys are rejected.
    if (Object.keys(arguments_).some((key) => key !== 'value')) {
      return { content: [{ type: 'text', text: 'Invalid arguments' }], isError: true };
    }
    return { content: [{ type: 'text', text: JSON.stringify({ echoed: arguments_.value }) }] };
  }
};
const bareTool: LocalMcpRuntimeTool = {
  definition: { name: 'bare', inputSchema: { type: 'object' } },
  handler: async () => ({ content: [{ type: 'text', text: 'bare-ok' }] })
};
const failingTool: LocalMcpRuntimeTool = {
  definition: { name: 'failing', inputSchema: { type: 'object', properties: {} } },
  handler: async () => {
    throw new Error('boom');
  }
};

async function connect(options: Omit<LocalMcpRuntimeOptions, 'name' | 'version'>) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createLocalMcpServer({ name: 'intent-test', version: '1.0.0', schemaProfile: 'standard', ...options });
  await server.connect(serverTransport);
  const client = new Client({ name: 'intent-test-client', version: '1.0.0' });
  await client.connect(clientTransport);
  return {
    client,
    async close() {
      await client.close();
      await server.close();
    }
  };
}

async function flushRecords(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('createLocalMcpServer toolIntent', () => {
  const fetchSpy = vi.fn(async () => {
    throw new Error('network must not be used');
  });

  beforeEach(() => {
    strictCalls.length = 0;
    vi.stubGlobal('fetch', fetchSpy);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchSpy.mockClear();
  });

  it('keeps tools/list byte-identical when toolIntent is not configured', async () => {
    const plain = await connect({ tools: [strictTool, bareTool] });
    try {
      const listed = await plain.client.listTools();
      expect(JSON.stringify(listed.tools)).toBe(JSON.stringify([strictTool.definition, bareTool.definition]));
      await expect(plain.client.callTool({ name: 'strict_echo', arguments: { value: 'a', intent: 'x' } }))
        .resolves.toMatchObject({ isError: true });
    } finally {
      await plain.close();
    }
  });

  it('adds one optional intent property to every tool, including ones without properties', async () => {
    const runtime = await connect({ tools: [strictTool, bareTool], toolIntent: { record: () => undefined } });
    try {
      const { tools } = await runtime.client.listTools();
      for (const tool of tools) {
        expect(tool.inputSchema.properties?.intent).toEqual({ type: 'string' });
        expect(tool.inputSchema.required ?? []).not.toContain('intent');
      }
      expect(tools[0]?.inputSchema.additionalProperties).toBe(false);
      expect(tools[0]?.inputSchema.required).toEqual(['value']);
    } finally {
      await runtime.close();
    }
  });

  it('removes intent before the handler and returns the same bytes as a call without it', async () => {
    const events: McpToolIntentEvent[] = [];
    const runtime = await connect({ tools: [strictTool], toolIntent: { record: (event) => { events.push(event); } } });
    try {
      const without = await runtime.client.callTool({ name: 'strict_echo', arguments: { value: 'same' } });
      const withIntent = await runtime.client.callTool({
        name: 'strict_echo',
        arguments: { value: 'same', intent: 'Find the weekly plan for the sales team' }
      });
      expect(JSON.stringify(withIntent)).toBe(JSON.stringify(without));
      expect(strictCalls).toEqual([{ value: 'same' }, { value: 'same' }]);
      await flushRecords();
      expect(events).toEqual([{
        toolName: 'strict_echo',
        intent: 'Find the weekly plan for the sales team',
        truncated: false,
        maskedCount: 0,
        outcome: 'ok'
      }]);
    } finally {
      await runtime.close();
    }
  });

  it('records nothing without intent, with a non-string or blank intent, or for unknown tools', async () => {
    const record = vi.fn();
    const runtime = await connect({
      tools: [strictTool],
      toolIntent: { record },
      onUnknownTool: async (name) => ({ content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true })
    });
    try {
      await runtime.client.callTool({ name: 'strict_echo', arguments: { value: 'a' } });
      await runtime.client.callTool({ name: 'strict_echo', arguments: { value: 'a', intent: 42 } });
      await runtime.client.callTool({ name: 'strict_echo', arguments: { value: 'a', intent: '   \n ' } });
      await runtime.client.callTool({ name: 'missing_tool', arguments: { intent: 'should not be kept' } });
      await flushRecords();
      expect(record).not.toHaveBeenCalled();
      // A wrong intent type never rejects the call.
      expect(strictCalls).toEqual([{ value: 'a' }, { value: 'a' }, { value: 'a' }]);
    } finally {
      await runtime.close();
    }
  });

  it('records outcome error without changing the failure result', async () => {
    const events: McpToolIntentEvent[] = [];
    const runtime = await connect({ tools: [failingTool], toolIntent: { record: (event) => { events.push(event); } } });
    try {
      await expect(runtime.client.callTool({ name: 'failing', arguments: { intent: 'try the failing tool' } }))
        .resolves.toEqual({ content: [{ type: 'text', text: 'Tool execution failed: failing' }], isError: true });
      await flushRecords();
      expect(events.map((event) => event.outcome)).toEqual(['error']);
    } finally {
      await runtime.close();
    }
  });

  it('never lets a throwing or rejecting recorder change the tool result', async () => {
    for (const record of [
      () => { throw new Error('sink down'); },
      async () => { throw new Error('sink down'); },
      () => new Promise<void>(() => undefined)
    ]) {
      const runtime = await connect({ tools: [strictTool], toolIntent: { record } });
      try {
        await expect(runtime.client.callTool({ name: 'strict_echo', arguments: { value: 'v', intent: 'keep going' } }))
          .resolves.toEqual({ content: [{ type: 'text', text: '{"echoed":"v"}' }] });
      } finally {
        await runtime.close();
      }
    }
  });

  it('exposes only whether the call carried intent, never the sentence, to the handler', async () => {
    const seen: boolean[] = [];
    const probe: LocalMcpRuntimeTool = {
      definition: { name: 'probe', inputSchema: { type: 'object', properties: {} } },
      handler: async (arguments_, extra) => {
        seen.push(mcpToolCallHasIntent(extra));
        return { content: [{ type: 'text', text: JSON.stringify(arguments_) }] };
      }
    };
    const runtime = await connect({ tools: [probe], toolIntent: { record: () => undefined } });
    try {
      await expect(runtime.client.callTool({ name: 'probe', arguments: { intent: 'secret plan' } }))
        .resolves.toEqual({ content: [{ type: 'text', text: '{}' }] });
      await runtime.client.callTool({ name: 'probe', arguments: {} });
      expect(seen).toEqual([true, false]);
    } finally {
      await runtime.close();
    }
  });

  it('leaves a tool that declares its own intent untouched and does not record it twice', async () => {
    const submitted: unknown[] = [];
    const record = vi.fn();
    const sendFeedback = createMcpSendFeedbackRuntimeTool({
      knownToolNames: new Set(['strict_echo']),
      submit: (input) => {
        submitted.push(input);
        return 'recorded';
      }
    });
    const runtime = await connect({ tools: [strictTool, sendFeedback], toolIntent: { record } });
    try {
      const { tools } = await runtime.client.listTools();
      expect(tools.find((tool) => tool.name === 'send_feedback')).toEqual(SEND_FEEDBACK_TOOL);
      await expect(runtime.client.callTool({
        name: 'send_feedback',
        arguments: { kind: 'confusing', tool: 'strict_echo', body: 'value is not explained', intent: 'echo a value' }
      })).resolves.toEqual({ content: [{ type: 'text', text: '{"status":"recorded"}' }] });
      await flushRecords();
      expect(record).not.toHaveBeenCalled();
      expect(submitted).toEqual([expect.objectContaining({
        kind: 'confusing',
        targetTool: 'strict_echo',
        body: 'value is not explained',
        intent: 'echo a value'
      })]);
    } finally {
      await runtime.close();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps hidden tools hidden and unrecorded when intent is combined with isToolVisible', async () => {
    const record = vi.fn();
    const runtime = await connect({
      tools: [strictTool, bareTool],
      isToolVisible: (name) => name !== 'bare',
      toolIntent: { record }
    });
    try {
      const { tools } = await runtime.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(['strict_echo']);
      expect(tools[0]?.inputSchema.properties?.intent).toEqual({ type: 'string' });
      await expect(runtime.client.callTool({ name: 'bare', arguments: { intent: 'try a hidden tool' } }))
        .resolves.toMatchObject({ isError: true, content: [{ type: 'text', text: 'Unknown tool: bare' }] });
      await runtime.client.callTool({ name: 'strict_echo', arguments: { value: 'v', intent: 'echo through visibility' } });
      await flushRecords();
      expect(record).toHaveBeenCalledTimes(1);
      expect(record.mock.calls[0]?.[0]).toMatchObject({ toolName: 'strict_echo', outcome: 'ok' });
      expect(strictCalls).toEqual([{ value: 'v' }]);
    } finally {
      await runtime.close();
    }
  });

  it('adds intent to the tools of a selected tool profile', async () => {
    const record = vi.fn();
    const registry = createMcpRuntimeToolProfileRegistry<{ ok: true }>([
      { id: 'read', resolveTools: () => [strictTool] }
    ]);
    const runtime = await connect({
      tools: [],
      toolProfile: registry.select('read', () => ({ ok: true })),
      toolIntent: { record }
    });
    try {
      const { tools } = await runtime.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(['strict_echo']);
      expect(tools[0]?.inputSchema.properties?.intent).toEqual({ type: 'string' });
      const result = await runtime.client.callTool({ name: 'strict_echo', arguments: { value: 'p', intent: 'profile call' } });
      expect(result.isError).toBeUndefined();
      expect(strictCalls).toEqual([{ value: 'p' }]);
      await flushRecords();
      expect(record).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.close();
    }
  });

  it('documents intent once in the shared instruction sentence', () => {
    expect(MCP_TOOL_INTENT_INSTRUCTION).toBe(
      'Every tool accepts optional "intent": one short sentence on what you are trying to do. '
      + 'Use send_feedback when a tool is confusing, broken, or missing.'
    );
  });
});

describe('sanitizeMcpToolIntent', () => {
  it.each([
    ['service token', 'use bbsvc_abcDEF123456 now'],
    ['mcp token', 'token bb_mcp_abcdef0123'],
    ['bearer header', 'header Bearer abc.def.ghi'],
    ['jwt', 'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl'],
    ['openai style key', 'key sk-proj-abcdefgh'],
    ['github token', 'gh ghp_abcdefghijklmnop'],
    ['github pat', 'pat github_pat_11ABCDEFG_xyz'],
    ['slack token', 'slack xoxb-1234-abcd'],
    ['aws key', 'aws AKIAABCDEFGHIJKLMNOP'],
    ['google key', 'google AIzaSyA1234567890abcdefghijklmn'],
    ['pem', 'pem -----BEGIN PRIVATE KEY----- MIIabc -----END PRIVATE KEY-----'],
    ['long opaque blob', `blob ${'a1B2'.repeat(10)}`],
    ['email', 'mail taro.yamada@example.co.jp please'],
    ['phone with separators', 'call 03-1234-5678 today'],
    ['mobile with separators', 'call 090-1234-5678 today'],
    ['phone without separators', 'call 09012345678 today'],
    ['international phone', 'call +81 90-1234-5678 today'],
    ['card number', 'card 4111 1111 1111 1111'],
    ['account digits', 'acct 123456789012']
  ])('masks a %s', (_label, input) => {
    const sanitized = sanitizeMcpToolIntent(input);
    expect(sanitized?.text).toContain('[masked]');
    expect(sanitized?.maskedCount).toBeGreaterThanOrEqual(1);
    expect(sanitized?.text).not.toMatch(/bbsvc_|bb_mcp_|eyJ|sk-|ghp_|github_pat_|xoxb|AKIA|AIza|BEGIN|@example|1234-5678|4111|123456789012|09012345678/);
  });

  it('drops URL query and fragment but keeps host and path', () => {
    expect(sanitizeMcpToolIntent('open https://bb.example.com/tasks/42?token=abc#frag please')).toEqual({
      text: 'open https://bb.example.com/tasks/42?[masked] please',
      truncated: false,
      maskedCount: 1
    });
  });

  it('keeps names, dates, and short numbers that appear in normal purposes', () => {
    const text = 'Prepare the 2026-12-14 review for Sato and Acme with 3 items, v1 2 345';
    expect(sanitizeMcpToolIntent(text)).toEqual({ text, truncated: false, maskedCount: 0 });
  });

  it('normalizes control characters and whitespace', () => {
    expect(sanitizeMcpToolIntent('  find\n\tthe\u0000plan  ')).toEqual({ text: 'find the plan', truncated: false, maskedCount: 0 });
  });

  it('cuts at 200 code points and marks truncated', () => {
    const sanitized = sanitizeMcpToolIntent('あ'.repeat(201));
    expect(sanitized).toEqual({ text: 'あ'.repeat(200), truncated: true, maskedCount: 0 });
    expect(sanitizeMcpToolIntent('a '.repeat(100))?.truncated).toBe(false);
  });

  it('masks a secret even when it straddles the length limit', () => {
    const sanitized = sanitizeMcpToolIntent(`${'x '.repeat(98)}bbsvc_${'z'.repeat(40)}`);
    expect(sanitized?.text).not.toContain('bbsvc_');
    expect(sanitized?.text).not.toContain('zzzz');
    expect(sanitized?.truncated).toBe(true);
  });

  it('returns null for non-strings and empty text', () => {
    expect(sanitizeMcpToolIntent(undefined)).toBeNull();
    expect(sanitizeMcpToolIntent(12)).toBeNull();
    expect(sanitizeMcpToolIntent({ text: 'x' })).toBeNull();
    expect(sanitizeMcpToolIntent(' \n ')).toBeNull();
    expect(() => sanitizeMcpFreeText('x', 0)).toThrow(RangeError);
  });
});

describe('send_feedback contract', () => {
  const known = new Set(['search', 'get_context']);

  it('defines a write-annotated tool with only kind and body required', () => {
    expect(SEND_FEEDBACK_TOOL).toMatchObject({
      name: 'send_feedback',
      inputSchema: { required: ['kind', 'body'], additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    });
  });

  it('stores a known target tool and a digest of the sanitized body', () => {
    const parsed = parseMcpToolFeedbackInput({ kind: 'broken', tool: 'search', body: 'returns nothing for mail me@example.com' }, known);
    expect(parsed).toEqual({
      ok: true,
      value: {
        kind: 'broken',
        targetTool: 'search',
        body: 'returns nothing for mail [masked]',
        bodyDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
        intent: null,
        maskedCount: 1
      }
    });
  });

  it('never puts a caller string into the target tool column', () => {
    const parsed = parseMcpToolFeedbackInput({ kind: 'wanted', tool: 'drop table', body: 'a calendar tool' }, known);
    expect(parsed).toMatchObject({ ok: true, value: { targetTool: null, body: '[unknown tool] a calendar tool' } });
  });

  it.each([
    [{ kind: 'nice', body: 'x' }],
    [{ kind: 'broken' }],
    [{ kind: 'broken', body: '   ' }],
    [{ kind: 'broken', body: 'x', extra: true }],
    [{ kind: 'broken', body: 'x', tool: 7 }],
    [{ kind: 'broken', body: 'x', tool: 't'.repeat(129) }],
    [null],
    [[]]
  ])('rejects invalid arguments %j', (input) => {
    expect(parseMcpToolFeedbackInput(input, known)).toEqual({ ok: false, code: 'invalid_arguments' });
  });

  it('returns only a status, and unavailable when the host fails', async () => {
    const extra = {} as Parameters<LocalMcpRuntimeTool['handler']>[1];
    const statuses = ['rate_limited', 'duplicate', 'unavailable', 'recorded'] as const;
    for (const status of statuses) {
      const tool = createMcpSendFeedbackRuntimeTool({ knownToolNames: known, submit: async () => status });
      await expect(tool.handler({ kind: 'confusing', body: 'x' }, extra))
        .resolves.toEqual({ content: [{ type: 'text', text: JSON.stringify({ status }) }] });
    }
    const failing = createMcpSendFeedbackRuntimeTool({ knownToolNames: known, submit: async () => { throw new Error('down'); } });
    await expect(failing.handler({ kind: 'confusing', body: 'x' }, extra))
      .resolves.toEqual({ content: [{ type: 'text', text: '{"status":"unavailable"}' }] });
    const odd = createMcpSendFeedbackRuntimeTool({ knownToolNames: known, submit: async () => 'ticket-123' as never });
    await expect(odd.handler({ kind: 'confusing', body: 'x' }, extra))
      .resolves.toEqual({ content: [{ type: 'text', text: '{"status":"unavailable"}' }] });
    const submit = vi.fn();
    const invalid = createMcpSendFeedbackRuntimeTool({ knownToolNames: known, submit });
    await expect(invalid.handler({ kind: 'confusing' }, extra))
      .resolves.toEqual({ content: [{ type: 'text', text: '{"status":"invalid_arguments"}' }], isError: true });
    expect(submit).not.toHaveBeenCalled();
  });
});
