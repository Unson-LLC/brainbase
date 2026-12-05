import { readFile } from 'node:fs/promises';

const sqlAssets = Object.freeze({
  'store-schema': 'store-schema.sql',
  'tenant-schema': 'tenant-schema.sql',
  'operation-schema': 'operation-schema.sql',
  'search-indexes': 'search-indexes.sql',
});

export type CanonicalTaskSqlAsset = keyof typeof sqlAssets;

/**
 * Reads packaged PostgreSQL SQL. Apply tenant-schema after store-schema.
 * Run the concurrent search indexes outside a transaction.
 */
export function readCanonicalTaskSql(asset: CanonicalTaskSqlAsset): Promise<string> {
  if (!Object.hasOwn(sqlAssets, asset)) {
    return Promise.reject(new RangeError('Unknown Canonical Task SQL asset'));
  }
  return readFile(new URL(`../contracts/canonical-task/${sqlAssets[asset]}`, import.meta.url), 'utf8');
}
