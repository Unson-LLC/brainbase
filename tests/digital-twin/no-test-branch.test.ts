import { readFileSync, readdirSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { expect, it } from 'vitest';

// The same forbidden patterns as brainbase-organization scripts/check-no-test-branch.mjs, applied to every
// production source file here. Only src/testing may know about tests or the Twin.
const FORBIDDEN = [
  ['isTest', /\bisTest\b/u],
  ["NODE_ENV === 'test'", /NODE_ENV\b['"\]]*\s*[!=]==?\s*['"`]test['"`]|['"`]test['"`]\s*[!=]==?\s*(?:process\.env\.|process\.env\[['"])?NODE_ENV/u],
  ['VITEST', /\bVITEST\b/u],
  ['NODE_TEST', /\bNODE_TEST\b/u],
  ['DIGITAL_TWIN', /\bDIGITAL_TWIN\b/u],
  ['testing/digital-twin', /testing\/digital-twin/u],
] as const;

it('keeps test branches and Twin imports out of production src', () => {
  const src = resolve(import.meta.dirname, '../../src');
  const testing = resolve(src, 'testing') + sep;
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .map(file => resolve(src, file))
    .filter(file => /\.(?:[cm]?[jt]s|tsx)$/.test(file) && !file.startsWith(testing));
  expect(files.length).toBeGreaterThan(0);
  const findings = files.flatMap(file => readFileSync(file, 'utf8').split('\n').flatMap((line, index) =>
    FORBIDDEN.filter(([, pattern]) => pattern.test(line)).map(([rule]) => `${relative(src, file)}:${index + 1} ${rule}`)));
  expect(findings).toEqual([]);
});
