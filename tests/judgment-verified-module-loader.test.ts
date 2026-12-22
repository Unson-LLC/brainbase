import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';

import {
  JUDGMENT_HARNESS_VERIFIED_MODULES,
  loadVerifiedJudgmentHarnessModule,
  loadVerifiedPackageModule
} from '../src/judgment-verified-module-loader.js';

const OUTBOX = '@unson/brainbase-mcp/judgment-event-outbox';
const OUTBOX_PATH = 'dist/judgment-event-outbox.js';
const OUTBOX_MODULE = [
  'export function enqueueJudgmentKnowledgeEvent() { return "enqueue"; }',
  'export function resolveJudgmentKnowledgeEventOutboxPaths() { return "paths"; }',
  'export function deliverJudgmentKnowledgeEventOutbox() { return "deliver"; }',
  'export function summarizeJudgmentKnowledgeEventOutbox() { return "summary"; }'
].join('\n');

type TarEntry = { name: string; body?: string; type?: string; linkName?: string };

function tarHeader(entry: TarEntry, size: number): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(entry.name, 0, 100, 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.write('        ', 148, 8, 'ascii');
  header.write(entry.type ?? '0', 156, 1, 'ascii');
  if (entry.linkName) header.write(entry.linkName, 157, 100, 'utf8');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

function pack(entries: TarEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const body = Buffer.from(entry.body ?? '', 'utf8');
    blocks.push(tarHeader(entry, body.length));
    if (body.length > 0) {
      blocks.push(body, Buffer.alloc((512 - (body.length % 512)) % 512, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function outboxPack(moduleBody = OUTBOX_MODULE): Buffer {
  return pack([
    { name: 'package/package.json', body: JSON.stringify({ name: '@unson/brainbase-mcp', type: 'module' }) },
    { name: `package/${OUTBOX_PATH}`, body: moduleBody }
  ]);
}

function outboxOptions(packageBytes: Buffer) {
  return {
    packageBytes,
    expectedSha256: sha256(packageBytes),
    moduleSpecifier: OUTBOX,
    allowedModuleSpecifiers: [OUTBOX],
    moduleRelativePath: OUTBOX_PATH,
    allowedModuleRelativePaths: [OUTBOX_PATH],
    requiredExports: JUDGMENT_HARNESS_VERIFIED_MODULES[OUTBOX].requiredExports
  };
}

async function extractionDirs(): Promise<string[]> {
  return (await readdir(tmpdir())).filter((name) => name.startsWith('brainbase-judgment-oss-'));
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('loadVerifiedPackageModule', () => {
  it('loads a hash-pinned module from a tarball path with the default importer and cleans up', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bb-verified-loader-'));
    roots.push(root);
    const bytes = outboxPack();
    const tarball = join(root, 'pkg.tgz');
    await writeFile(tarball, bytes);
    const before = await extractionDirs();

    const { packageBytes: _ignored, ...options } = outboxOptions(bytes);
    const module = await loadVerifiedPackageModule({ ...options, packageTarball: tarball });

    expect((module.summarizeJudgmentKnowledgeEventOutbox as () => string)()).toBe('summary');
    expect(await extractionDirs()).toEqual(before);
  });

  it('passes the verified bytes and entries to an injected verifier and importer', async () => {
    const bytes = outboxPack();
    const seen: Record<string, unknown>[] = [];
    const imported: string[] = [];
    const module = await loadVerifiedPackageModule({
      ...outboxOptions(bytes),
      verifier: (context) => {
        seen.push({ ...context });
        return true;
      },
      importModule: async (modulePath) => {
        imported.push(modulePath);
        return {
          enqueueJudgmentKnowledgeEvent: () => 'stub',
          resolveJudgmentKnowledgeEventOutboxPaths: () => 'stub',
          deliverJudgmentKnowledgeEventOutbox: () => 'stub',
          summarizeJudgmentKnowledgeEventOutbox: () => 'stub'
        };
      }
    });
    expect((module.enqueueJudgmentKnowledgeEvent as () => string)()).toBe('stub');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      actualSha256: sha256(bytes),
      moduleSpecifier: OUTBOX,
      moduleRelativePath: OUTBOX_PATH,
      entries: ['package/package.json', `package/${OUTBOX_PATH}`]
    });
    expect(Buffer.compare(seen[0].packageBytes as Buffer, bytes)).toBe(0);
    expect(imported).toHaveLength(1);
    expect(imported[0]).toMatch(/judgment-event-outbox\.js$/u);
  });

  it.each([
    ['returns false', () => false],
    ['throws', () => { throw new Error('signature mismatch'); }],
    ['rejects', async () => { throw new Error('manifest mismatch'); }]
  ])('fails closed without importing when the verifier %s', async (_label, verifier) => {
    let imported = false;
    const before = await extractionDirs();
    await expect(loadVerifiedPackageModule({
      ...outboxOptions(outboxPack()),
      verifier,
      importModule: async () => { imported = true; return {}; }
    })).rejects.toMatchObject({ code: 'judgment_event_oss_package_verifier_rejected' });
    expect(imported).toBe(false);
    expect(await extractionDirs()).toEqual(before);
  });

  it('fails closed on a SHA-256 mismatch before parsing or verifying', async () => {
    let verified = false;
    await expect(loadVerifiedPackageModule({
      ...outboxOptions(outboxPack()),
      expectedSha256: 'a'.repeat(64),
      verifier: () => { verified = true; }
    })).rejects.toMatchObject({
      code: 'judgment_event_oss_package_sha256_mismatch',
      expected_sha256: 'a'.repeat(64)
    });
    expect(verified).toBe(false);
  });

  it('requires a pin and a valid digest', async () => {
    await expect(loadVerifiedPackageModule({})).rejects.toThrow('judgment_event_oss_package_pin_required');
    await expect(loadVerifiedPackageModule({ ...outboxOptions(outboxPack()), expectedSha256: 'xyz' }))
      .rejects.toThrow('judgment_event_oss_package_sha256_invalid');
  });

  it('rejects specifiers and relative paths outside the allowlists', async () => {
    const options = outboxOptions(outboxPack());
    await expect(loadVerifiedPackageModule({ ...options, moduleSpecifier: '@evil/pkg' }))
      .rejects.toThrow('judgment_event_oss_module_specifier_invalid');
    await expect(loadVerifiedPackageModule({ ...options, moduleRelativePath: 'dist/other.js' }))
      .rejects.toThrow('judgment_event_oss_module_path_invalid');
    await expect(loadVerifiedPackageModule({
      ...options,
      moduleRelativePath: 'dist/../dist/judgment-event-outbox.js',
      allowedModuleRelativePaths: ['dist/../dist/judgment-event-outbox.js']
    })).rejects.toThrow('judgment_event_oss_module_path_invalid');
  });

  it('rejects link entries and path escapes before extraction', async () => {
    const symlinkPack = pack([
      { name: 'package/package.json', body: '{}' },
      { name: `package/${OUTBOX_PATH}`, type: '2', linkName: '/etc/passwd' }
    ]);
    await expect(loadVerifiedPackageModule(outboxOptions(symlinkPack)))
      .rejects.toThrow('judgment_event_oss_tar_link_not_allowed');
    const escapePack = pack([{ name: 'package/../escape.js', body: 'x' }]);
    await expect(loadVerifiedPackageModule(outboxOptions(escapePack)))
      .rejects.toMatchObject({ code: 'judgment_event_oss_tar_invalid' });
  });

  it('rejects a module that does not satisfy the export contract', async () => {
    await expect(loadVerifiedPackageModule(outboxOptions(outboxPack('export const nothing = 1;'))))
      .rejects.toThrow('judgment_event_oss_module_contract_invalid');
  });

  it('wraps importer failures', async () => {
    await expect(loadVerifiedPackageModule({
      ...outboxOptions(outboxPack()),
      importModule: async () => { throw new Error('boom'); }
    })).rejects.toMatchObject({ code: 'judgment_event_oss_module_load_failed' });
  });
});

describe('loadVerifiedJudgmentHarnessModule', () => {
  it('derives the allowlist and export contract from the manifest', async () => {
    const bytes = outboxPack();
    const module = await loadVerifiedJudgmentHarnessModule({
      packageBytes: bytes,
      expectedSha256: sha256(bytes),
      moduleSpecifier: OUTBOX
    });
    expect((module.deliverJudgmentKnowledgeEventOutbox as () => string)()).toBe('deliver');
  });

  it('rejects specifiers that are not in the manifest, including prototype keys', async () => {
    const bytes = outboxPack();
    for (const moduleSpecifier of ['@unson/brainbase-mcp/judgment-dag', 'constructor', '__proto__']) {
      await expect(loadVerifiedJudgmentHarnessModule({
        packageBytes: bytes,
        expectedSha256: sha256(bytes),
        moduleSpecifier
      })).rejects.toThrow('judgment_event_oss_module_specifier_invalid');
    }
  });

  it('accepts an injected manifest and extra required exports', async () => {
    const bytes = outboxPack();
    await expect(loadVerifiedJudgmentHarnessModule({
      packageBytes: bytes,
      expectedSha256: sha256(bytes),
      moduleSpecifier: OUTBOX,
      requiredExports: ['missingExport']
    })).rejects.toThrow('judgment_event_oss_module_contract_invalid');
    const module = await loadVerifiedJudgmentHarnessModule({
      packageBytes: bytes,
      expectedSha256: sha256(bytes),
      moduleSpecifier: 'custom/outbox',
      manifest: { 'custom/outbox': { moduleRelativePath: OUTBOX_PATH, requiredExports: ['enqueueJudgmentKnowledgeEvent'] } }
    });
    expect(typeof module.enqueueJudgmentKnowledgeEvent).toBe('function');
  });

  it('keeps the manifest aligned with the public package exports', async () => {
    const { readFileSync } = await import('node:fs');
    const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      exports: Record<string, { import?: string }>;
    };
    for (const [specifier, contract] of Object.entries(JUDGMENT_HARNESS_VERIFIED_MODULES)) {
      const subpath = `.${specifier.slice('@unson/brainbase-mcp'.length)}`;
      expect(packageJson.exports[subpath]?.import).toBe(`./${contract.moduleRelativePath}`);
    }
  });
});
