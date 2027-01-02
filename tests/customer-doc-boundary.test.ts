import { execFile } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { containsTerm, termDigest } from '../scripts/customer-term-digest.mjs';

const repoRoot = process.cwd();
const execFileAsync = promisify(execFile);

type TermDigest = { length: number; fingerprint: number; sha256: string };
type CustomerDocLedger = {
  documents: Array<{ relocated_to_generic_paths: string[] }>;
  forbidden_term_digests: TermDigest[];
  scan_exclude_path_prefixes: Array<{ prefix: string; reason: string }>;
};

async function loadLedger(): Promise<CustomerDocLedger> {
  return JSON.parse(await readFile(join(repoRoot, 'docs/management/customer-doc-ledger.json'), 'utf8'));
}

// CI logs are public, so a violation names the digest and never the matched text.
function findViolations(files: Array<{ path: string; text: string }>, digests: TermDigest[]): string[] {
  return files.flatMap(({ path, text }) => digests
    .filter((digest) => containsTerm(`${path}\n${text}`, digest))
    .map((digest) => `${path}: contains forbidden term ${digest.sha256.slice(0, 12)}`));
}

describe('customer document boundary', () => {
  it('keeps the shared generic onboarding docs in place', async () => {
    const paths = (await loadLedger()).documents.flatMap((document) => document.relocated_to_generic_paths);
    expect(paths.length).toBeGreaterThan(0);
    await Promise.all(paths.map((path) => access(join(repoRoot, path))));
  });

  it('matches a term by digest in any case, at any position, in a path or a body', () => {
    const digests = [termDigest('Example Customer'), termDigest('架空')];
    const hit = (path: string, text: string) => findViolations([{ path, text }], digests).length;
    expect(hit('a.md', 'EXAMPLE customer')).toBe(1);
    expect(hit('a.md', 'see <example customer>.')).toBe(1);
    expect(hit('a.md', '担当は架空さん')).toBe(1);
    expect(hit('docs/example customer/a.md', '')).toBe(1);
    expect(hit('a.md', 'example custome')).toBe(0);
    expect(hit('a.md', 'generic adopter')).toBe(0);
    expect(findViolations([{ path: 'a.md', text: 'Example Customer' }], digests)[0]).not.toMatch(/example customer/i);
  });

  it('finds no forbidden customer identifier in any tracked path or text file', async () => {
    const ledger = await loadLedger();
    expect(ledger.forbidden_term_digests.length).toBeGreaterThan(0);
    for (const digest of ledger.forbidden_term_digests) {
      expect(digest).toEqual({
        length: expect.any(Number),
        fingerprint: expect.any(Number),
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/)
      });
    }

    const { stdout } = await execFileAsync('git', ['ls-files', '-z'], { cwd: repoRoot, maxBuffer: 20 * 1024 * 1024 });
    const paths = stdout.split('\0').filter((path) => path
      && !ledger.scan_exclude_path_prefixes.some(({ prefix }) => path.startsWith(prefix)));
    expect(paths.length).toBeGreaterThan(0);

    const files = await Promise.all(paths.map(async (path) => {
      const text = await readFile(join(repoRoot, path), 'utf8');
      return { path, text: text.includes('\0') ? '' : text };
    }));
    expect(findViolations(files, ledger.forbidden_term_digests)).toEqual([]);
  });
});
