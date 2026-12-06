import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, dirname, relative, sep } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const testing = resolve(root, 'dist/testing');
const isTesting = (file: string) => file === testing || file.startsWith(testing + sep);
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

function entryPoints(value: unknown): string[] {
  if (typeof value === 'string') {
    if (value.includes('*')) {
      // The dist wildcard also exposes opt-in testing modules. Enumerate its runtime part.
      return readdirSync(resolve(root, 'dist'), { recursive: true, encoding: 'utf8' })
        .map(file => resolve(root, 'dist', file)).filter(file => !isTesting(file));
    }
    return [resolve(root, value)];
  }
  if (value && typeof value === 'object') return Object.values(value).flatMap(entryPoints);
  return [];
}

it('keeps dist/index.js and every runtime export independent of dist/testing', () => {
  const exports = Object.entries(pkg.exports).filter(([key]) => !key.startsWith('./testing/'));
  const pending = [resolve(root, 'dist/index.js'), ...entryPoints(pkg.bin), ...exports.flatMap(([, target]) => entryPoints(target))];
  const visited = new Set<string>();
  while (pending.length) {
    const file = pending.pop()!;
    if (visited.has(file) || !/\.(?:[cm]?js|d\.ts)$/.test(file)) continue;
    visited.add(file);
    const source = readFileSync(file, 'utf8');
    const { importedFiles, referencedFiles } = ts.preProcessFile(source, true, true);
    for (const { fileName: module } of [...importedFiles, ...referencedFiles]) {
      const target = module.startsWith('.') ? resolve(dirname(file), module)
        : module.startsWith(pkg.name + '/') ? resolve(root, module.slice(pkg.name.length + 1)) : undefined;
      if (!target) continue;
      if (isTesting(target) || target.startsWith(resolve(root, 'testing') + sep)) {
        throw new Error(`${relative(root, file)} imports ${module}`);
      }
      if (/\.(?:[cm]?js|d\.ts)$/.test(target)) pending.push(target);
    }
  }
  expect(visited.has(resolve(root, 'dist/index.js'))).toBe(true);
}, 12_000);

it('exports the opt-in built module and its public types', async () => {
  const target = pkg.exports['./testing/digital-twin'];
  expect(target).toEqual({
    import: './dist/testing/digital-twin/index.js',
    types: './dist/testing/digital-twin/index.d.ts',
  });
  expect(statSync(resolve(root, target.types)).isFile()).toBe(true);
  const twin = await import('@unson/brainbase-mcp/testing/digital-twin');
  expect(typeof twin.startDigitalTwin).toBe('function');
});
