import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, afterEach } from 'vitest';
import { ConfigParser } from '../src/config-parser.js';

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function makeRecordingLogger() {
  const errors: string[] = [];
  return {
    errors,
    logger: {
      debug: () => undefined,
      error: (message: string) => {
        errors.push(message);
      },
    },
  };
}

async function makeParser(configContents: string, logger = makeRecordingLogger().logger) {
  const root = await mkdtemp(join(tmpdir(), 'brainbase-config-parser-'));
  tempDirectories.push(root);
  const configPath = join(root, 'config.yml');
  const slackDir = join(root, 'codex', 'common', 'meta', 'slack');
  const brainbaseRoot = join(root, 'brainbase');
  const projectsRoot = join(root, 'projects');
  await mkdir(slackDir, { recursive: true });
  await writeFile(configPath, configContents, 'utf8');
  return {
    parser: new ConfigParser({ configPath, slackDir, brainbaseRoot, projectsRoot, logger }),
    configPath,
    slackDir,
    root,
  };
}

describe('ConfigParser', () => {
  it('requires every filesystem path from the host and does not use workspace defaults', () => {
    expect(() => new ConfigParser()).toThrow('ConfigParser requires an explicit configPath path');
    expect(() => new ConfigParser({
      configPath: '/tmp/config.yml',
      slackDir: '/tmp/slack',
      brainbaseRoot: '/tmp/brainbase',
    } as never)).toThrow('ConfigParser requires an explicit projectsRoot path');
  });

  it('loads injected paths and preserves cache invalidation semantics', async () => {
    const { parser, configPath, root } = await makeParser([
      'projects:',
      '  - id: first',
      '    local:',
      '      path: "${PROJECTS_ROOT:-/ignored}/first"',
      '',
    ].join('\n'));

    expect(await parser.getProjects()).toEqual({
      root,
      projects: [{
        id: 'first',
        local: { path: join(root, 'projects', 'first') },
      }],
    });

    await writeFile(configPath, 'projects:\n  - id: second\n', 'utf8');
    expect((await parser.getProjects()).projects[0].id).toBe('first');

    parser.invalidateCache();
    expect((await parser.getProjects()).projects[0].id).toBe('second');
    expect(parser.getProjects).toBeDefined();
    expect(dirname(parser.brainbaseRoot)).toBe(root);
  });

  it.each([
    ['an empty file', ''],
    ['a whitespace-only file', '  \n'],
    ['a comment-only file', '# no projects yet\n'],
    ['an explicit empty document', '---\n'],
  ])('treats %s as a loaded empty catalog', async (_label, contents) => {
    const recorder = makeRecordingLogger();
    const { parser } = await makeParser(contents, recorder.logger);

    expect((await parser.getProjects()).projects).toEqual([]);
    const integrity = await parser.checkIntegrity();
    expect(integrity.source).toMatchObject({ status: 'loaded' });
    expect(integrity.issues.map((issue) => issue.type)).not.toContain('config_source_unavailable');
    expect(recorder.errors).toEqual([]);
  });

  it('keeps the js-yaml 4 shape for !!set and complex mapping keys', async () => {
    const { parser } = await makeParser([
      'projects:',
      '  - id: legacy-shapes',
      '    tags: !!set {alpha, beta}',
      '    aliases:',
      '      ? [first, second]',
      '      : joined',
      '',
    ].join('\n'));

    const [project] = (await parser.getProjects()).projects as Array<Record<string, unknown>>;
    expect(project.tags).toEqual({ alpha: null, beta: null });
    expect(project.tags).not.toBeInstanceOf(Set);
    expect(project.aliases).toEqual({ 'first,second': 'joined' });
  });

  it('keeps YAML 1.1 merge keys and timestamps that config.yml relied on', async () => {
    const { parser } = await makeParser([
      'defaults: &defaults',
      '  owner: team-a',
      '  since: 2026-01-01',
      'projects:',
      '  - <<: *defaults',
      '    id: merged',
      '',
    ].join('\n'));

    const [project] = (await parser.getProjects()).projects as Array<Record<string, unknown>>;
    expect(project).toMatchObject({ id: 'merged', owner: 'team-a' });
    expect(project).not.toHaveProperty('<<');
    expect(project.since).toBeInstanceOf(Date);
    expect((project.since as Date).toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it.each([
    ['broken flow syntax', 'projects: [\n'],
    ['duplicated keys', 'projects: []\nprojects: []\n'],
    ['multiple documents', 'projects: []\n---\nprojects: []\n'],
    ['a !!set entry with a non-null value', 'projects: []\ntags: !!set {a: 1}\n'],
  ])('reports %s in config.yml as an invalid catalog source', async (_label, contents) => {
    const recorder = makeRecordingLogger();
    const { parser } = await makeParser(contents, recorder.logger);

    expect((await parser.getProjects()).projects).toEqual([]);
    const integrity = await parser.checkIntegrity();
    expect(integrity.source).toMatchObject({ status: 'invalid' });
    expect(integrity.issues).toContainEqual(expect.objectContaining({
      type: 'config_source_unavailable',
      severity: 'error',
    }));
    expect(recorder.errors).toContain('Failed to load config.yml:');
  });

  it('keeps an invalid config.yml cached until invalidateCache is called', async () => {
    const { parser, configPath } = await makeParser('projects: [\n');

    expect((await parser.checkIntegrity()).source).toMatchObject({ status: 'invalid' });
    await writeFile(configPath, 'projects:\n  - id: repaired\n', 'utf8');
    expect((await parser.getProjects()).projects).toEqual([]);

    parser.invalidateCache();
    expect((await parser.getProjects()).projects).toEqual([{ id: 'repaired' }]);
    expect((await parser.checkIntegrity()).source).toMatchObject({ status: 'loaded' });
  });

  it('falls back to defaults for empty or invalid Slack YAML and logs only the invalid one', async () => {
    const recorder = makeRecordingLogger();
    const { parser, slackDir } = await makeParser('projects: []\n', recorder.logger);
    await writeFile(join(slackDir, 'workspaces.yml'), '', 'utf8');
    await writeFile(join(slackDir, 'channels.yml'), 'channels: [\n', 'utf8');
    await writeFile(join(slackDir, 'members.yml'), 'members:\n  - slack_id: U1\n', 'utf8');

    expect(await parser.getWorkspaces()).toEqual({});
    expect(await parser.getChannels()).toEqual([]);
    expect(await parser.getMembers()).toEqual([{ slack_id: 'U1' }]);
    expect(recorder.errors).toEqual(['Failed to load channels.yml:']);
  });
});
