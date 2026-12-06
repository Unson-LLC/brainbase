import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { createServer } from '../src/server.js';

describe('VibePro knowledge event MCP wiring', () => {
  it('advertises the idempotent write only with an explicit host connection', async () => {
    for (const configured of [false, true]) {
      const server = createServer(configured ? {
        knowledgeEvents: {
          apiUrl: 'https://example.test',
          tokenManager: { async getToken() { throw new Error('Token unavailable'); } },
        },
      } : {});
      const client = new Client({ name: 'knowledge-events-test', version: '1' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        const tool = (await client.listTools()).tools.find(({ name }) => name === 'brainbase_knowledge_event_record');
        if (configured) {
          expect(tool?.annotations).toEqual({
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          });
          const response = await client.callTool({ name: tool!.name, arguments: { event: {} } });
          expect(response.content).toEqual([{
            type: 'text',
            text: expect.stringContaining('knowledge_event_invalid'),
          }]);
        } else {
          expect(tool).toBeUndefined();
        }
      } finally {
        await client.close();
        await server.close();
      }
    }
  });
});
