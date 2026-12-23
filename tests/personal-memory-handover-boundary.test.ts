import { describe, expect, it } from 'vitest';
import { selectLocalMemories, type LocalMemory } from '../src/personal-memory-handover.js';

function memory(id: string, body: string): LocalMemory {
  const store = 'personal-knowledge-v1';
  return {
    id,
    store,
    type: null,
    preview: body,
    memoryDigest: `digest-${body}`,
    content: {
      body,
      body_hash: `hash-${body}`,
      source: { system: 'brainbase-oss', store },
      source_pointer: { memory_id: id }
    },
    status: 'unregistered'
  };
}

describe('selectLocalMemories', () => {
  const first = memory('v1:first', 'First note');
  const second = memory('v1:second', 'Second note');
  const duplicate = memory('v1:first', 'Conflicting note');

  it('keeps first-request order after trimming IDs and dropping blanks and repeats', () => {
    expect(selectLocalMemories(
      [first, second],
      [' v1:second ', '  ', 'v1:first', 'v1:second', 'v1:first']
    )).toEqual([second, first]);
  });

  it('excludes both records for an unrequested duplicate ID', () => {
    expect(selectLocalMemories([first, second, duplicate], ['v1:second'])).toEqual([second]);
  });

  it('rejects the entire selection when a requested ID identifies two records', () => {
    expect(() => selectLocalMemories([first, second, duplicate], ['v1:second', 'v1:first']))
      .toThrow('personal_memory_ambiguous_id: v1:first appears more than once in the local store; nothing was sent');
  });
});
