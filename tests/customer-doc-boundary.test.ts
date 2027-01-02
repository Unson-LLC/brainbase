import { execFile } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const execFileAsync = promisify(execFile);

// This repository is public, so it holds neither the confidential terms nor hashes that could be
// reversed into them. A private-side run injects the terms through BRAINBASE_FORBIDDEN_TERMS_JSON.
// Public CI has no terms: there the scan below always runs over every tracked file and proves that
// the pipeline works, but it cannot tell whether a real confidential term is present.
//
// Made-up terms are assembled at run time so that this file never matches its own scan.
const EXAMPLE_TERM = ['Example', 'Customer'].join(' ');
const ABSENT_TERM = ['zz', 'made', 'up', 'sentinel', 'zz'].join('-');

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

async function readTrackedFiles(): Promise<TextFile[]> {
  const { stdout } = await execFileAsync('git', ['ls-files', '-z'], { cwd: repoRoot, maxBuffer: 20 * 1024 * 1024 });
  return Promise.all(stdout.split('\0').filter(Boolean).map(async (path) => {
    const text = await readFile(join(repoRoot, path), 'utf8');
    return { path, text: text.includes('\0') ? '' : text };
  }));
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
    expect(parseTerms(JSON.stringify([` ${EXAMPLE_TERM} `, '架空']))).toEqual([EXAMPLE_TERM.toLowerCase(), '架空']);
    for (const invalid of [EXAMPLE_TERM, `"${EXAMPLE_TERM}"`, `{"a":"${EXAMPLE_TERM}"}`, '[1]', '[" "]']) {
      expect(() => parseTerms(invalid)).toThrow(/^BRAINBASE_FORBIDDEN_TERMS_JSON (is not valid JSON|must be an array of non-empty strings)$/);
    }
  });

  it('matches a term in any case, in a path or a body, without printing it', () => {
    const terms = parseTerms(JSON.stringify([EXAMPLE_TERM, '架空']));
    const check = (path: string, text: string) => findViolations([{ path, text }], terms);
    expect(check('a.md', `see <${EXAMPLE_TERM.toUpperCase()}>.`)).toEqual(['a.md: matches term #1']);
    expect(check('a.md', '担当は架空さん')).toEqual(['a.md: matches term #2']);
    expect(check(`docs/${EXAMPLE_TERM}/a.md`, '')).toEqual(['tracked file #1: matches term #1']);
    expect(check('a.md', EXAMPLE_TERM.slice(0, -1))).toEqual([]);
    expect(findViolations([{ path: 'a.md', text: EXAMPLE_TERM }], [])).toEqual([]);
  });

  it('scans every tracked path and text file for the configured terms', async () => {
    const files = await readTrackedFiles();
    const self = files.find(({ path }) => path === 'tests/customer-doc-boundary.test.ts');
    expect(self?.text).toContain("describe('customer document boundary'");

    // Clean as checked out, and a term added to any one of the files is reported for that file.
    const terms = parseTerms(JSON.stringify([ABSENT_TERM]));
    expect(findViolations(files, terms)).toEqual([]);
    const planted = files.map(({ path, text }) => ({ path, text: `${text}\n${ABSENT_TERM.toUpperCase()}\n` }));
    expect(findViolations(planted, terms)).toEqual(files.map(({ path }) => `${path}: matches term #1`));

    // Checks the injected terms on a private-side run. The list is empty in public CI.
    expect(findViolations(files, configuredTerms)).toEqual([]);
  });
});
