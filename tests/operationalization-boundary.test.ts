import { describe, it, expect } from 'vitest';
import { buildOperationalizationPlan, type OperationalizationPlan } from '../src/operationalization.js';

function commands(plan: OperationalizationPlan) {
  return Object.fromEntries(plan.pending.map(({ id, command }) => [id, command]));
}

describe('buildOperationalizationPlan', () => {
  it('defaults to the generic agent, placeholder paths and initial progress', () => {
    const plan = buildOperationalizationPlan();

    expect(plan.completed).toEqual(['Personal OSの準備を開始済み。']);
    expect(commands(plan)).toMatchObject({
      'public-skills': 'brainbase onboard:skills --target portable',
      routines: 'brainbase onboard:routines --target codex --cwd "<brainbase-checkout>"',
      'mcp-config': 'brainbase onboard:install --target <agent> --dir "<personal-os-dir>" --dry-run',
      verification: 'brainbase doctor --dir "<personal-os-dir>"'
    });
  });

  it.each([
    { target: 'codex', skills: 'codex', routines: 'codex', install: 'codex' },
    { target: 'claude', skills: 'claude', routines: 'claude', install: 'claude' },
    { target: 'codecode', skills: 'portable', routines: 'codex', install: 'codecode' },
    { target: 'agent', skills: 'portable', routines: 'codex', install: '<agent>' }
  ] as const)('selects skills, routines and install commands for $target', ({ target, skills, routines, install }) => {
    const plan = buildOperationalizationPlan({ target, cwd: '/work/checkout', dataDir: '/data/personal-os' });

    expect(commands(plan)).toMatchObject({
      'public-skills': `brainbase onboard:skills --target ${skills}`,
      routines: `brainbase onboard:routines --target ${routines} --cwd /work/checkout`,
      'mcp-config': `brainbase onboard:install --target ${install} --dir /data/personal-os --dry-run`,
      verification: 'brainbase doctor --dir /data/personal-os'
    });
  });

  it('quotes paths with spaces wherever they are used', () => {
    const plan = buildOperationalizationPlan({ cwd: '/my checkout', dataDir: '/personal data' });

    expect(commands(plan)).toMatchObject({
      routines: 'brainbase onboard:routines --target codex --cwd "/my checkout"',
      'mcp-config': 'brainbase onboard:install --target <agent> --dir "/personal data" --dry-run',
      verification: 'brainbase doctor --dir "/personal data"'
    });
  });

  it('updates completed steps without clearing pending setup when first value is ready', () => {
    const initial = buildOperationalizationPlan({ firstValueReady: false });
    const ready = buildOperationalizationPlan({ firstValueReady: true });

    expect(initial.completed).toEqual(['Personal OSの準備を開始済み。']);
    expect(ready.completed).toEqual([
      '承認した最小文脈をローカルへ保存済み。',
      'doctorでCLI文脈プレビューの準備完了を確認可能。',
      'onboard:demoを実行した場合も、確認できるのはローカルCLIサンプルだけ。'
    ]);
    expect(ready.pending).toEqual(initial.pending);
  });
});
