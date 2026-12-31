import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** The screen is 会社の正本 (#1688); its old name must not come back in anything the product shows. */
describe('retired screen name', () => {
  it('leaves no 情報と関係 in the shipped UI or in the source of the host and the CLI', () => {
    const files = ['ui', 'src'].flatMap((directory) => readdirSync(join(ROOT, directory), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(?:[cm]?[jt]s|css|html|json)$/u.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name)));
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((file) => readFileSync(file, 'utf8').includes('情報と関係'))).toEqual([]);
  });
});
