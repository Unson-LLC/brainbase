import { describe, expect, it } from 'vitest';
import { buildOperationalizationPlan } from '../src/operationalization.js';

describe('buildOperationalizationPlan', () => {
  it.each([
    { target: undefined, skills: 'portable', routines: 'codex', install: '<agent>' },
    { target: 'codex', skills: 'codex', routines: 'codex', install: 'codex' },
    { target: 'claude', skills: 'claude', routines: 'claude', install: 'claude' },
    { target: 'codecode', skills: 'portable', routines: 'codex', install: 'codecode' }
  ] as const)('generates the five pending commands for target $target', ({ target, skills, routines, install }) => {
    const plan = target === undefined ? buildOperationalizationPlan() : buildOperationalizationPlan({ target });

    expect(plan.pending.map(({ id, status, command }) => ({ id, status, command }))).toEqual([
      { id: 'public-skills', status: 'pending', command: `brainbase onboard:skills --target ${skills}` },
      { id: 'routines', status: 'pending', command: `brainbase onboard:routines --target ${routines} --cwd "<brainbase-checkout>"` },
      { id: 'mcp-config', status: 'pending', command: `brainbase onboard:install --target ${install} --dir "<personal-os-dir>" --dry-run` },
      {
        id: 'source-allowlist',
        status: 'pending',
        command: 'brainbase onboard:diagnose-sources --email <provider> --calendar <provider> --drive <provider> --drive-folder <folder-id> --tasks <tool>'
      },
      { id: 'verification', status: 'pending', command: 'brainbase doctor --dir "<personal-os-dir>"' }
    ]);
  });

  it('reports only the start of Personal OS setup when first value is false or omitted', () => {
    const expected = ['Personal OSの準備を開始済み。'];

    expect(buildOperationalizationPlan().completed).toEqual(expected);
    expect(buildOperationalizationPlan({ firstValueReady: false }).completed).toEqual(expected);
  });

  it('reports the local preparation milestones when first value is ready', () => {
    expect(buildOperationalizationPlan({ firstValueReady: true }).completed).toEqual([
      '承認した最小文脈をローカルへ保存済み。',
      'doctorでCLI文脈プレビューの準備完了を確認可能。',
      'onboard:demoを実行した場合も、確認できるのはローカルCLIサンプルだけ。'
    ]);
  });

  it.each([
    {
      dataDir: '/tmp/personal "os"',
      cwd: '/tmp/my workspace/brainbase',
      expectedDir: String.raw`"/tmp/personal \"os\""`,
      expectedCwd: '"/tmp/my workspace/brainbase"'
    },
    {
      dataDir: '/tmp/personal-os_1.2',
      cwd: './workspace/brainbase',
      expectedDir: '/tmp/personal-os_1.2',
      expectedCwd: './workspace/brainbase'
    }
  ])('formats path arguments for $dataDir and $cwd', ({ dataDir, cwd, expectedDir, expectedCwd }) => {
    const { pending } = buildOperationalizationPlan({ target: 'codex', dataDir, cwd });

    expect(pending.find(({ id }) => id === 'routines')?.command)
      .toBe(`brainbase onboard:routines --target codex --cwd ${expectedCwd}`);
    expect(pending.find(({ id }) => id === 'mcp-config')?.command)
      .toBe(`brainbase onboard:install --target codex --dir ${expectedDir} --dry-run`);
    expect(pending.find(({ id }) => id === 'verification')?.command)
      .toBe(`brainbase doctor --dir ${expectedDir}`);
  });

  it('includes the required order, safety rules, and completion checks', () => {
    const { recommendedOrder, safetyRules, completionCheck } = buildOperationalizationPlan();

    expect(recommendedOrder).toEqual([
      expect.stringContaining('設定へ反映し、エージェントを再起動'),
      expect.stringContaining('resolve_entity、get_context、search'),
      expect.stringContaining('利用者本人に役立ったか'),
      expect.stringContaining('公開スキルを配置'),
      expect.stringContaining('ohayo / oyasumi / retroを確認付きで登録'),
      expect.stringContaining('参照許可範囲を決め、取込と候補レビュー'),
      expect.stringContaining('doctorを実行し、新しいエージェントセッション')
    ]);
    expect(safetyRules).toEqual(expect.arrayContaining([
      expect.stringContaining('利用者の承認なしに実設定、スケジュール、正本ファクトを書き込みません'),
      expect.stringContaining('MCPプレビューをインストール完了扱いしません'),
      expect.stringContaining('APIキー、更新トークンをチャットへ貼るよう求めません'),
      expect.stringContaining('正本化前にレビュー')
    ]));
    expect(completionCheck).toEqual(expect.arrayContaining([
      expect.stringContaining('resolve_entity/get_context/searchを使って現実の依頼へ回答済み'),
      expect.stringContaining('利用者本人がその回答を役立つと確認済み'),
      expect.stringContaining('残っている運用設定をすべて記載済み'),
      expect.stringContaining('実設定反映後、対象エージェントからBrainbase MCP resolve_entity/get_context/searchを呼び出せる'),
      expect.stringContaining('参照許可範囲と候補レビューを完了、または明示的に延期済み')
    ]));
  });
});
