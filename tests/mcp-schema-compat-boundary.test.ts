import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { parseExplicitMcpSchemaProfile } from '../src/tools/mcp-schema-compat.js';

describe('parseExplicitMcpSchemaProfile', () => {
  it('normalizes repeated values in a comma-separated string', () => {
    assert.deepEqual(parseExplicitMcpSchemaProfile(' GeMiNi, , gemini '), {
      ok: true,
      profile: 'gemini',
    });
  });

  it('treats an array with only empty fields as an absent profile', () => {
    assert.deepEqual(parseExplicitMcpSchemaProfile([' , ', '', '\t']), {
      ok: true,
      profile: null,
    });
  });

  it('combines comma-separated values across header entries', () => {
    assert.deepEqual(parseExplicitMcpSchemaProfile(['', ' StAnDaRd, STANDARD ', 'standard']), {
      ok: true,
      profile: 'standard',
    });
  });

  it('returns only the first unknown token, trimmed with its case preserved', () => {
    assert.deepEqual(parseExplicitMcpSchemaProfile(['gemini', ' FutureProfile , other ']), {
      ok: false,
      value: 'FutureProfile',
    });
  });

  it('reports all nonempty tokens in their original order and case on conflict', () => {
    assert.deepEqual(parseExplicitMcpSchemaProfile([' Standard, , GeMiNi ', 'STANDARD']), {
      ok: false,
      value: 'Standard,GeMiNi,STANDARD',
    });
  });
});
