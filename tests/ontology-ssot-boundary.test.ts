import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { auditPersonalOsDirectory } from '../src/ontology-ssot.js';
import { initializePersonalOs } from '../src/ssot.js';
import { createFixturePersonalOs } from './fixtures.js';

const CANONICAL_FILES = ['graph.json', 'relationships.json', 'personal-kg.jsonl', 'decisions.jsonl'] as const;

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'brainbase-ontology-ssot-boundary-'));
  dirs.push(dir);
  return dir;
}

async function initializedDir(): Promise<string> {
  const dir = await tempDir();
  await initializePersonalOs(dir);
  return dir;
}

async function snapshot(dir: string): Promise<Record<string, string>> {
  const entries = await readdir(dir);
  const files = await Promise.all(CANONICAL_FILES.map(async (name) => [name, await readFile(join(dir, name), 'utf8')] as const));
  return { __entries: entries.sort().join(','), ...Object.fromEntries(files) };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('auditPersonalOsDirectory: complete canonical set', () => {
  it('returns a complete, violation-free audit for a freshly initialized directory', async () => {
    const dir = await initializedDir();

    await expect(auditPersonalOsDirectory(dir)).resolves.toEqual({
      status: 'complete',
      ontologyVersion: '2.0.0',
      violationCount: 0,
      violations: [],
      counts: { entities: 0, relationships: 0, personalKg: 0, decisions: 0 },
      coverage: { complete: true, unavailableSources: [] },
      issues: []
    });
  });

  it('counts every canonical record of a populated directory', async () => {
    const dir = await tempDir();
    await createFixturePersonalOs(dir);

    const audit = await auditPersonalOsDirectory(dir);

    expect(audit).toMatchObject({
      status: 'complete',
      ontologyVersion: '2.0.0',
      violationCount: 0,
      counts: { entities: 4, relationships: 1, personalKg: 4, decisions: 1 },
      coverage: { complete: true, unavailableSources: [] },
      issues: []
    });
  });

  it('reports semantic violations while keeping coverage complete', async () => {
    const dir = await initializedDir();
    await writeFile(join(dir, 'relationships.json'), JSON.stringify({
      version: 1,
      relationships: [
        { id: 'rel-1', person: 'Ghost', context: 'first' },
        { id: 'rel-1', person: 'Ghost', context: 'second' }
      ]
    }));

    const audit = await auditPersonalOsDirectory(dir);

    expect(audit.status).toBe('complete');
    expect(audit.coverage).toEqual({ complete: true, unavailableSources: [] });
    expect(audit.issues).toEqual([]);
    expect(audit.counts).toMatchObject({ relationships: 2 });
    expect(audit.violationCount).toBe(audit.violations.length);
    expect(audit.violations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        ruleId: 'ONT-RELATIONSHIP-ID-UNIQUE',
        severity: 'error',
        path: 'relationships.relationships[1].id'
      }),
      expect.objectContaining({ ruleId: 'ONT-RELATIONSHIP-PERSON-RESOLVES', severity: 'warning' })
    ]));
  });

  it('applies no semantic rules when the legacy 0.0.0 version is requested', async () => {
    const dir = await initializedDir();
    await writeFile(join(dir, 'relationships.json'), JSON.stringify({
      version: 1,
      relationships: [
        { id: 'rel-1', person: 'Ghost', context: 'first' },
        { id: 'rel-1', person: 'Ghost', context: 'second' }
      ]
    }));

    await expect(auditPersonalOsDirectory(dir, { ontologyVersion: '0.0.0' })).resolves.toMatchObject({
      status: 'complete',
      ontologyVersion: '0.0.0',
      violationCount: 0,
      violations: []
    });
  });

  it('does not modify canonical files or leave lock/staging entries behind', async () => {
    const dir = await tempDir();
    await createFixturePersonalOs(dir);
    const before = await snapshot(dir);

    await auditPersonalOsDirectory(dir);

    expect(await snapshot(dir)).toEqual(before);
  });
});

describe('auditPersonalOsDirectory: missing canonical files', () => {
  it('returns unverified with every canonical source unavailable for an empty directory', async () => {
    const dir = await tempDir();

    await expect(auditPersonalOsDirectory(dir)).resolves.toEqual({
      status: 'unverified',
      ontologyVersion: '2.0.0',
      violationCount: null,
      violations: [],
      counts: null,
      coverage: { complete: false, unavailableSources: [...CANONICAL_FILES] },
      issues: [{
        ruleId: 'ONT-AUDIT-SOURCE-UNAVAILABLE',
        severity: 'error',
        path: dir,
        message: `Partial canonical SSOT set in ${dir}: found none`
      }]
    });
  });

  it('returns unverified for a directory that does not exist', async () => {
    const dir = join(await tempDir(), 'missing');

    const audit = await auditPersonalOsDirectory(dir);

    expect(audit).toMatchObject({
      status: 'unverified',
      violationCount: null,
      counts: null,
      coverage: { complete: false },
      issues: [{ ruleId: 'ONT-AUDIT-SOURCE-UNAVAILABLE', severity: 'error', path: dir }]
    });
  });

  it.each(CANONICAL_FILES)('returns unverified when only %s is missing', async (missing) => {
    const dir = await initializedDir();
    await rm(join(dir, missing));

    const audit = await auditPersonalOsDirectory(dir);
    const present = CANONICAL_FILES.filter((name) => name !== missing);

    expect(audit.status).toBe('unverified');
    expect(audit.violationCount).toBeNull();
    expect(audit.counts).toBeNull();
    expect(audit.coverage.complete).toBe(false);
    expect(audit.issues).toEqual([{
      ruleId: 'ONT-AUDIT-SOURCE-UNAVAILABLE',
      severity: 'error',
      path: dir,
      message: `Partial canonical SSOT set in ${dir}: found ${present.join(', ')}`
    }]);
    // Current behaviour: unavailableSources is derived from file names that appear in the
    // loader's error message. The partial-set message lists the files that were *found*,
    // so the present files are reported and the missing file is not.
    expect(audit.coverage.unavailableSources).toEqual(present);
    expect(audit.coverage.unavailableSources).not.toContain(missing);
  });
});

describe('auditPersonalOsDirectory: invalid canonical structure', () => {
  it('names graph.json when it is not valid JSON', async () => {
    const dir = await initializedDir();
    await writeFile(join(dir, 'graph.json'), '{');

    const audit = await auditPersonalOsDirectory(dir);

    expect(audit).toMatchObject({
      status: 'unverified',
      violationCount: null,
      counts: null,
      coverage: { complete: false, unavailableSources: ['graph.json'] }
    });
    expect(audit.issues).toHaveLength(1);
    expect(audit.issues[0].message).toMatch(/^Failed to read canonical SSOT file .*graph\.json: /);
  });

  it('names graph.json when the path is a directory instead of a file', async () => {
    const dir = await initializedDir();
    await rm(join(dir, 'graph.json'));
    await mkdir(join(dir, 'graph.json'));

    const audit = await auditPersonalOsDirectory(dir);

    expect(audit.status).toBe('unverified');
    expect(audit.coverage.unavailableSources).toEqual(['graph.json']);
    expect(audit.issues[0].message).toMatch(/EISDIR/);
  });

  it.each(['personal-kg.jsonl', 'decisions.jsonl'] as const)('names %s when a line fails its schema', async (fileName) => {
    const dir = await initializedDir();
    await writeFile(join(dir, fileName), '{"unexpected":true}\n');

    const audit = await auditPersonalOsDirectory(dir);

    expect(audit.status).toBe('unverified');
    expect(audit.coverage).toEqual({ complete: false, unavailableSources: [fileName] });
    expect(audit.issues[0].message).toMatch(new RegExp(`^Invalid ${fileName.replace('.', '\\.')} line 1: `));
  });

  it('falls back to every canonical source when the error names no file', async () => {
    const dir = await initializedDir();
    await writeFile(join(dir, 'graph.json'), JSON.stringify({ version: 2, entities: [], edges: [] }));

    const audit = await auditPersonalOsDirectory(dir);

    expect(audit.status).toBe('unverified');
    expect(audit.coverage.unavailableSources).toEqual([...CANONICAL_FILES]);
    expect(audit.issues[0].message).toMatch(/GRAPH-ONTOLOGY-REQUIRED/);
  });

  it('falls back to every canonical source for a relationships.json schema failure', async () => {
    const dir = await initializedDir();
    await writeFile(join(dir, 'relationships.json'), JSON.stringify({ relationships: 'not-an-array' }));

    const audit = await auditPersonalOsDirectory(dir);

    expect(audit.status).toBe('unverified');
    expect(audit.coverage.unavailableSources).toEqual([...CANONICAL_FILES]);
  });
});

describe('auditPersonalOsDirectory: ontology version option', () => {
  it('echoes the requested supported version on the unverified path', async () => {
    const dir = await tempDir();

    await expect(auditPersonalOsDirectory(dir, { ontologyVersion: '1.0.0' })).resolves.toMatchObject({
      status: 'unverified',
      ontologyVersion: '1.0.0'
    });
  });

  it('rejects an unsupported version for a valid directory', async () => {
    const dir = await initializedDir();

    await expect(
      auditPersonalOsDirectory(dir, { ontologyVersion: '9.9.9' as never })
    ).rejects.toThrow(/Unsupported ontology version "9\.9\.9"/);
  });

  it('rejects an unsupported version even when the directory is unreadable', async () => {
    const dir = await tempDir();

    await expect(
      auditPersonalOsDirectory(dir, { ontologyVersion: '9.9.9' as never })
    ).rejects.toThrow(/Unsupported ontology version "9\.9\.9"/);
  });
});
