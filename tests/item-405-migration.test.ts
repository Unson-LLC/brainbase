import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildJudgmentFrameCatalog, type JudgmentFrameSourceRecord } from '../src/judgment-frame.js';

const script = 'scripts/migrations/item-405.mjs';
const mapping = JSON.parse(readFileSync('scripts/migrations/item-405-mapping.json', 'utf8')) as Array<{
  id: string;
  before: { tier: number | null; status: string };
  domain?: string;
  parents?: string[];
}>;
const confirmation = ['--apply', '--confirm', 'ITEM-405-LOCAL-EXPORT'];

it('previews all 51 mappings, stages both modes, and restores exact bytes while rejecting drift', () => {
  const directory = mkdtempSync(join(tmpdir(), 'item-405-'));
  try {
    const input = join(directory, 'export.json');
    const domains = join(directory, 'domains.json');
    const firstSnapshot = join(directory, 'before-tier-only.json');
    const secondSnapshot = join(directory, 'before-full-retire.json');
    const rows = mapping.map(({ id, before }) => ({
      id,
      entity_type: 'philosophy',
      project_code: 'brainbase',
      project_id: 'fixture-global',
      lifecycle_status: 'active',
      payload: {
        ...before,
        statement: 'Synthetic philosophy',
        ...(id === mapping[0].id ? { foundation: { revision: '1', adoptionState: 'draft' } } : {}),
      },
    }));
    const original = JSON.stringify({ records: rows });
    writeFileSync(input, original);
    writeFileSync(domains, JSON.stringify(Object.fromEntries(mapping.flatMap(({ domain }) =>
      domain ? [[domain, { project_code: domain, project_id: `fixture-${domain}` }]] : []))));
    const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [script, '--input', input, ...args], { encoding: 'utf8' }));
    const fail = (...args: string[]) => spawnSync(process.execPath, [script, '--input', input, ...args], { encoding: 'utf8' });
    const full = ['--mode', 'full-retire', '--domains', domains];
    const contents = () => readFileSync(input, 'utf8');

    const preview = run(...full);
    expect(preview).toMatchObject({
      applied: false, total: 51, missing: 0, duplicates: 0,
      counts: { tier_1: 5, tier_2: 8, tier_3: 7, retired: 31 },
    });
    expect(new Set(preview.changes.map(({ id }: { id: string }) => id)).size).toBe(51);
    expect(preview.changes.find(({ id }: { id: string }) => id === 'phi_ai_as_org_unit').parents)
      .toEqual(['phi_assets_not_one_offs', 'phi_position_before_role']);
    expect(contents()).toBe(original);
    expect(fail('--apply', '--snapshot', firstSnapshot).stderr).toContain('Writes require');

    const staged = run(...confirmation, '--snapshot', firstSnapshot);
    expect(staged.changed).toBe(13);
    const stagedBytes = contents();
    expect(JSON.parse(stagedBytes).records.slice(13)).toEqual(rows.slice(13));

    const applied = run(...full, ...confirmation, '--snapshot', secondSnapshot);
    expect(applied.changed).toBe(38);
    const migrated = contents();
    const records = JSON.parse(migrated).records as Array<JudgmentFrameSourceRecord & { project_code: string }>;
    const { catalog } = buildJudgmentFrameCatalog(records.filter(({ project_code }) => project_code === 'brainbase'));
    expect(catalog.items.map(({ id }) => id).sort()).toEqual(mapping.slice(0, 13).map(({ id }) => id).sort());
    expect(catalog.items.every(({ status }) => status === 'active')).toBe(true);
    writeFileSync(input, migrated + '\n');
    expect(fail('--rollback', secondSnapshot, ...confirmation).stderr).toContain('Snapshot does not match');
    writeFileSync(input, migrated);
    expect(run('--rollback', secondSnapshot).applied).toBe(false);
    expect(contents()).toBe(migrated);
    run('--rollback', secondSnapshot, ...confirmation);
    expect(contents()).toBe(stagedBytes);
    run('--rollback', firstSnapshot, ...confirmation);
    expect(contents()).toBe(original);

    writeFileSync(input, JSON.stringify({ records: [...rows.slice(1), rows[1]] }));
    expect(fail(...full).stderr).toContain('Duplicate entity');
    writeFileSync(input, JSON.stringify({ records: rows.slice(1) }));
    expect(fail(...full).stderr).toContain('Expected exactly 51');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
