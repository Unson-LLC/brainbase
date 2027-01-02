import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Lets a consumer smoke install the dependency versions of this repository's
 * lockfile from an npm cache that `npm ci` has already filled.
 *
 * A plain `npm install <tarball>` resolves every range against the registry, about
 * 270 requests, so the result depends on the day and on the network. Tests that
 * check the package contents set the two variables below. Release validation leaves
 * them unset and keeps resolving from the registry, as a real consumer does.
 */
export async function prepareLockedInstall(environment, consumerRoot) {
  const lockfile = environment.BRAINBASE_CONSUMER_SMOKE_LOCKFILE;
  const cache = environment.BRAINBASE_CONSUMER_SMOKE_NPM_CACHE;
  if (!lockfile && !cache) return { args: [], environment: {} };
  if (!lockfile || !cache) throw new Error('a locked consumer smoke needs both the lockfile and the npm cache');
  const { name, version } = JSON.parse(await readFile(path.join(consumerRoot, 'package.json'), 'utf8'));
  const { lockfileVersion, packages } = JSON.parse(await readFile(lockfile, 'utf8'));
  const production = Object.entries(packages).filter(([location, entry]) => location && !entry.dev && !entry.devOptional);
  await writeFile(path.join(consumerRoot, 'package-lock.json'), JSON.stringify({
    name,
    version,
    lockfileVersion,
    requires: true,
    packages: { '': { name, version }, ...Object.fromEntries(production) }
  }));
  return { args: ['--prefer-offline'], environment: { NPM_CONFIG_CACHE: cache } };
}
