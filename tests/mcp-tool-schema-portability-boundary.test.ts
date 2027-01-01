import { describe, expect, it } from 'vitest';
import { normalizeMcpToolInputSchemaForProfile } from '../src/mcp-tool-schema-portability.js';

describe('nested MCP tool schema requirements', () => {
  it('keeps omission notes local to required fields even when siblings share a schema', () => {
    const note = { type: ['string', 'null'], description: 'Note.' };
    const input = {
      type: 'object' as const,
      properties: {
        details: {
          type: 'object',
          properties: { id: { type: 'integer' }, current: note, previous: note },
          required: ['id', 'current'],
        },
      },
    };
    const original = structuredClone(input);

    expect(normalizeMcpToolInputSchemaForProfile(input, 'gemini')).toStrictEqual({
      type: 'object',
      properties: {
        details: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            current: { type: 'string', nullable: true, description: 'Note. Omit or pass null when unset.' },
            previous: { type: 'string', nullable: true, description: 'Note. null is also accepted.' },
          },
          required: ['id'],
        },
      },
    });
    expect(input).toStrictEqual(original);
  });

  it('removes an empty required list from array items while keeping the array required', () => {
    const input = {
      type: 'object' as const,
      properties: {
        rows: {
          type: 'array',
          items: {
            type: 'object',
            properties: { score: { type: ['number', 'null'] }, label: { type: 'string' } },
            required: ['score'],
          },
        },
      },
      required: ['rows'],
    };
    const original = structuredClone(input);

    expect(normalizeMcpToolInputSchemaForProfile(input, 'gemini')).toStrictEqual({
      type: 'object',
      properties: {
        rows: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              score: { type: 'number', nullable: true, description: 'Omit or pass null when unset.' },
              label: { type: 'string' },
            },
          },
        },
      },
      required: ['rows'],
    });
    expect(input).toStrictEqual(original);
  });
});
