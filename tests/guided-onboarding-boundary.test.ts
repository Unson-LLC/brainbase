import { describe, expect, it } from 'vitest';
import { buildGuidedFirstRun, renderGuidedFirstRun } from '../src/guided-onboarding.js';

const input = { dataDir: '/fixtures/brainbase', target: 'codex' } as const;

describe('buildGuidedFirstRun', () => {
  it('defaults to a disconnected Japanese guide without canonical writes', () => {
    const guide = buildGuidedFirstRun(input);

    expect(guide.language).toBe('ja');
    expect(guide.profile).toBe('google-workspace-local');
    expect(guide.initialized).toMatchObject({ personalOs: true, canonicalFactWrites: false });
    expect(guide.currentStatus).toEqual({ connected: false, missing: ['self', 'work', 'relationships'] });
    expect(guide.answers).toStrictEqual({
      selfName: undefined,
      values: [],
      projectName: undefined,
      email: 'google-workspace',
      secondaryEmails: [],
      calendar: 'google-calendar',
      drive: 'google-drive',
      driveFolders: [],
      localFolders: [],
      tasks: 'scattered-calendar-notes',
      inactiveTaskTools: []
    });
  });

  it.each([undefined, { name: '' }])('omits registration commands for project %j', (project) => {
    const { projectRegistration, nextCommands } = buildGuidedFirstRun({ ...input, project });

    expect(projectRegistration.available).toBe(false);
    expect(projectRegistration.dryRunCommand).toBeUndefined();
    expect(projectRegistration.writeCommand).toBeUndefined();
    expect(nextCommands.map(({ id }) => id)).not.toContain('project-dry-run');
    expect(nextCommands.map(({ id }) => id)).not.toContain('project-write');
    expect(nextCommands.find(({ id }) => id === 'self-seed')?.command)
      .toContain('--relationship "<関係者>|<役割>|<AIに覚えてほしい文脈>"');
  });

  it('previews all stakeholders, seeds only the first and reserves --write for approval', () => {
    const guide = buildGuidedFirstRun({
      ...input,
      project: {
        name: 'Sample Moon',
        stakeholders: [
          { person: 'Aki', role: 'Lead', context: 'Review scope' },
          { person: 'Ren', context: 'Check dates' }
        ]
      }
    });
    const { available, dryRunCommand, writeCommand } = guide.projectRegistration;
    const commands = Object.fromEntries(guide.nextCommands.map(({ id, command }) => [id, command]));

    expect(guide.initialized.canonicalFactWrites).toBe(false);
    expect(available).toBe(true);
    expect(dryRunCommand).toContain('brainbase onboard:projects --dir /fixtures/brainbase --name "Sample Moon"');
    expect(dryRunCommand).toContain('--stakeholder "Aki|Lead|Review scope"');
    expect(dryRunCommand).toContain('--stakeholder "Ren||Check dates"');
    expect(dryRunCommand).not.toContain('--write');
    expect(writeCommand).toBe(`${dryRunCommand} --write`);
    expect(commands['project-dry-run']).toBe(dryRunCommand);
    expect(commands['project-write']).toBe(writeCommand);
    expect(commands['self-seed']).toContain('--relationship "Aki|Lead|Review scope"');
    expect(commands['self-seed']).not.toContain('Ren');
  });
});

describe('renderGuidedFirstRun', () => {
  it('prints the guide as two-space JSON with one final newline', () => {
    expect(renderGuidedFirstRun(input, 'json')).toBe(JSON.stringify(buildGuidedFirstRun(input), null, 2) + '\n');
  });

  it('suggests seeding while even one area is missing', () => {
    const brief = renderGuidedFirstRun({ ...input, missing: ['relationships'] }, 'markdown');

    expect(brief).toContain('- 不足: 関係者');
    expect(brief).toContain('## 次に実行\n`brainbase onboard:seed ');
    expect(brief).not.toContain('onboard:install');
  });

  it('suggests an install preview when nothing is missing', () => {
    const brief = renderGuidedFirstRun({ ...input, missing: [] }, 'markdown');

    expect(brief).toContain('- 不足: なし');
    expect(brief).toContain('## 次に実行\n`brainbase onboard:install --target codex --dir /fixtures/brainbase --dry-run`');
    expect(brief).not.toContain('onboard:seed');
  });

  it('expands the brief next step into interview and approval guidance only with details', () => {
    const brief = renderGuidedFirstRun(input, 'markdown');
    const detailed = renderGuidedFirstRun(input, 'markdown', true);

    expect(brief).toContain('--details');
    expect(detailed).toContain('- 正本ファクト書き込み: なし');
    expect(detailed).not.toContain('## 次に実行');
    for (const heading of ['## エージェントの聞き取り', '## プロジェクト登録', '## 承認ルール', '## 完了条件']) {
      expect(brief).not.toContain(heading);
      expect(detailed).toContain(heading);
    }
  });
});
