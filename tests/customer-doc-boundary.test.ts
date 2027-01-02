import { execFile } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const execFileAsync = promisify(execFile);
const TERMS_ENV = 'BRAINBASE_FORBIDDEN_TERMS_JSON';
const rawTerms = process.env[TERMS_ENV]?.trim() ?? '';

type CustomerDocLedger = {
  documents: Array<{ relocated_to_generic_paths: string[] }>;
};

async function loadLedger(): Promise<CustomerDocLedger> {
  return JSON.parse(await readFile(join(repoRoot, 'docs/management/customer-doc-ledger.json'), 'utf8'));
}

// CI logs are public. JSON.parse quotes its input in the error it throws, so that error is
// replaced, not rethrown or attached as a cause.
function parseTerms(raw: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`${TERMS_ENV} is not valid JSON`);
  }
  const valid = Array.isArray(value) && value.length > 0
    && value.every((term) => typeof term === 'string' && term.trim() !== '');
  if (!valid) throw new Error(`${TERMS_ENV} must be a non-empty JSON array of non-blank strings`);
  return (value as string[]).map((term) => term.trim());
}

function termPattern(terms: string[], flags: string): RegExp {
  const longestFirst = [...terms].sort((a, b) => b.length - a.length);
  return new RegExp(longestFirst.map((term) => term.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('|'), flags);
}

// A violation names the term by its position in the list. Terms inside the path are masked too.
function findViolations(files: Array<{ path: string; text: string }>, terms: string[]): string[] {
  const patterns = terms.map((term) => termPattern([term], 'iu'));
  const anyTerm = termPattern(terms, 'giu');
  return files.flatMap(({ path, text }) => patterns.flatMap((pattern, index) => (
    pattern.test(path) || pattern.test(text)
      ? [`${path.replace(anyTerm, '***')}: contains forbidden term #${index + 1}`]
      : []
  )));
}

describe('customer document boundary', () => {
  it('keeps the shared generic onboarding docs in place', async () => {
    const paths = (await loadLedger()).documents.flatMap((document) => document.relocated_to_generic_paths);
    expect(paths.length).toBeGreaterThan(0);
    await Promise.all(paths.map((path) => access(join(repoRoot, path))));
  });

  it('keeps the term list and its digests out of the public ledger', async () => {
    const ledger = await loadLedger();
    expect(ledger).not.toHaveProperty('forbidden_terms');
    expect(ledger).not.toHaveProperty('forbidden_term_digests');
  });

  it('matches a term in any case, at any position, in a path or a body', () => {
    const terms = ['Example Customer', '架空', 'a.b (c)'];
    const find = (path: string, text: string) => findViolations([{ path, text }], terms);
    expect(find('a.md', 'see <EXAMPLE customer>.')).toEqual(['a.md: contains forbidden term #1']);
    expect(find('a.md', '担当は架空さん')).toEqual(['a.md: contains forbidden term #2']);
    expect(find('a.md', 'A.B (C)')).toEqual(['a.md: contains forbidden term #3']);
    expect(find('a.md', 'axb (c)')).toEqual([]);
    expect(find('a.md', 'example custome')).toEqual([]);
    expect(find('a.md', 'generic adopter')).toEqual([]);
  });

  it('masks a term that appears in the reported path', () => {
    expect(findViolations([{ path: 'docs/Example Customer/架空.md', text: '' }], ['Example', 'example customer', '架空']))
      .toEqual([1, 2, 3].map((number) => `docs/***/***.md: contains forbidden term #${number}`));
  });

  it('reads a JSON array of terms and rejects anything else without quoting it', () => {
    expect(parseTerms('["Example Customer", " 架空 "]')).toEqual(['Example Customer', '架空']);

    const errorFor = (raw: string): Error => {
      try {
        parseTerms(raw);
      } catch (error) {
        return error as Error;
      }
      throw new Error('expected the input to be rejected');
    };
    for (const raw of ['Example Customer', '["Example Customer"', '{"terms":["Example Customer"]}', '["Example Customer", 1]', '["Example Customer", " "]', '[]']) {
      const error = errorFor(raw);
      expect(error.message).toContain(TERMS_ENV);
      expect(`${error.stack}${String(error.cause)}`).not.toMatch(/example/i);
    }
  });

  it.skipIf(rawTerms === '')('finds no forbidden term in any tracked path or text file', async () => {
    const terms = parseTerms(rawTerms);
    const { stdout } = await execFileAsync('git', ['ls-files', '-z'], { cwd: repoRoot, maxBuffer: 20 * 1024 * 1024 });
    const paths = stdout.split('\0').filter(Boolean);
    expect(paths.length).toBeGreaterThan(0);

    const files = await Promise.all(paths.map(async (path) => {
      const text = await readFile(join(repoRoot, path), 'utf8');
      return { path, text: text.includes('\0') ? '' : text };
    }));
    expect(findViolations(files, terms)).toEqual([]);
  });
});
