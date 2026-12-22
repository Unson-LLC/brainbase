import fs from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigParser } from '../src/config-parser.js';

function makeParser(yaml: string) {
  vi.spyOn(fs, 'readFile').mockResolvedValue(yaml);
  return new ConfigParser({
    configPath: '/fixture/config.yml',
    slackDir: '/fixture/slack',
    brainbaseRoot: '/fixture/brainbase',
    projectsRoot: '/fixture/projects',
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ConfigParser YAML defaults', () => {
  it.each([
    { yaml: '', fallback: 7, expected: 7 },
    { yaml: 'null', fallback: true, expected: true },
    { yaml: 'false', fallback: true, expected: false },
    { yaml: '0', fallback: 7, expected: 0 },
    { yaml: '42', fallback: 7, expected: 42 },
  ])('reads "$yaml" with fallback $fallback', async ({ yaml, fallback, expected }) => {
    const parser = makeParser(yaml);
    expect(await parser._loadYamlFile(parser.configPath, fallback)).toBe(expected);
  });

  it('keeps omitted project fields absent and preserves explicit booleans and numbers', async () => {
    const parser = makeParser(`
projects:
  - id: omitted
  - id: explicit
    archived: false
    catalog_version: 0
  - id: archived
    archived: true
    catalog_version: 2
`);

    expect((await parser.getProjects()).projects).toStrictEqual([
      { id: 'omitted' },
      { id: 'explicit', archived: false, catalog_version: 0 },
      { id: 'archived', archived: true, catalog_version: 2 },
    ]);
  });
});
