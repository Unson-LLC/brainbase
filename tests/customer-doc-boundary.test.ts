import { execFile } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const execFileAsync = promisify(execFile);

type CustomerDocLedger = {
  documents: Array<{ relocated_to_generic_paths: string[] }>;
};
type TextFile = { path: string; text: string };

async function loadLedger(): Promise<CustomerDocLedger> {
  return JSON.parse(await readFile(join(repoRoot, 'docs/management/customer-doc-ledger.json'), 'utf8'));
}

// Errors stay fixed strings: JSON.parse messages quote their input, and CI logs are public.
function parseTerms(raw = ''): string[] {
  if (!raw.trim()) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('BRAINBASE_FORBIDDEN_TERMS_JSON is not valid JSON');
  }
  if (!Array.isArray(value) || !value.every((term) => typeof term === 'string' && term.trim())) {
    throw new Error('BRAINBASE_FORBIDDEN_TERMS_JSON must be an array of non-empty strings');
  }
  return value.map((term: string) => term.trim().toLowerCase());
}

// Reports positions only. A path can itself contain a term, so it is hidden when it does.
function findViolations(files: TextFile[], terms: string[]): string[] {
  return files.flatMap(({ path, text }, fileIndex) => {
    const lowerPath = path.toLowerCase();
    const lowerText = text.toLowerCase();
    const label = terms.some((term) => lowerPath.includes(term)) ? `tracked file #${fileIndex + 1}` : path;
    return terms.flatMap((term, termIndex) => (
      lowerPath.includes(term) || lowerText.includes(term) ? [`${label}: matches term #${termIndex + 1}`] : []
    ));
  });
}

const configuredTerms = parseTerms(process.env.BRAINBASE_FORBIDDEN_TERMS_JSON);

describe('customer document boundary', () => {
  it('keeps the shared generic onboarding docs in place', async () => {
    const paths = (await loadLedger()).documents.flatMap((document) => document.relocated_to_generic_paths);
    expect(paths.length).toBeGreaterThan(0);
    await Promise.all(paths.map((path) => access(join(repoRoot, path))));
  });

  it('keeps term lists and digests out of the ledger', async () => {
    const ledger = await loadLedger();
    expect(Object.keys(ledger).sort()).toEqual(['documents', 'record_note', 'schema_version']);
    expect(JSON.stringify(ledger)).not.toMatch(/[0-9a-f]{32}/i);
  });

  it('reads terms from a JSON array and treats an unset value as empty', () => {
    expect(parseTerms(undefined)).toEqual([]);
    expect(parseTerms(' ')).toEqual([]);
    expect(parseTerms('[]')).toEqual([]);
    expect(parseTerms('[" Example Customer ", "架空"]')).toEqual(['example customer', '架空']);
    for (const invalid of ['Example Customer', '"Example Customer"', '{"a":"Example Customer"}', '[1]', '[" "]']) {
      expect(() => parseTerms(invalid)).toThrow(/^BRAINBASE_FORBIDDEN_TERMS_JSON (is not valid JSON|must be an array of non-empty strings)$/);
    }
  });

  it('matches a term in any case, in a path or a body, without printing it', () => {
    const terms = parseTerms('["Example Customer", "架空"]');
    const check = (path: string, text: string) => findViolations([{ path, text }], terms);
    expect(check('a.md', 'see <EXAMPLE customer>.')).toEqual(['a.md: matches term #1']);
    expect(check('a.md', '担当は架空さん')).toEqual(['a.md: matches term #2']);
    expect(check('docs/Example Customer/a.md', '')).toEqual(['tracked file #1: matches term #1']);
    expect(check('a.md', 'example custome')).toEqual([]);
    expect(findViolations([{ path: 'a.md', text: 'Example Customer' }], [])).toEqual([]);
  });

  it.skipIf(configuredTerms.length === 0)('finds no configured term in any tracked path or text file', async () => {
    const { stdout } = await execFileAsync('git', ['ls-files', '-z'], { cwd: repoRoot, maxBuffer: 20 * 1024 * 1024 });
    const paths = stdout.split('\0').filter(Boolean);
    expect(paths.length).toBeGreaterThan(0);

    const files = await Promise.all(paths.map(async (path) => {
      const text = await readFile(join(repoRoot, path), 'utf8');
      return { path, text: text.includes('\0') ? '' : text };
    }));
    expect(findViolations(files, configuredTerms)).toEqual([]);
  });
});
