import { realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const REGISTRATION_ID = /^[a-f0-9]{32}$/u;

const REPOSITORY_HOST = /^[a-z0-9][a-z0-9.-]*(?::[0-9]+)?$/u;
const REPOSITORY_PATH = /^[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)+$/u;
/**
 * Hosts whose repository paths ignore case: there, `Owner/App` and `owner/app`
 * are one repository. Elsewhere (a self-hosted server may tell them apart),
 * the path is compared exactly.
 */
const CASE_INSENSITIVE_PATH_HOSTS = new Set(['github.com']);

/**
 * A `host/owner/name` identifier in its one spelling: the host lowercased,
 * the path lowercased only on a host whose paths ignore case. Nothing is
 * stripped, so an identifier read back from the config stays the same.
 */
export function canonicalRepositoryIdentifier(entry: string): string | null {
  const value = entry.trim().replace(/\/+$/u, '');
  const slash = value.indexOf('/');
  if (slash <= 0) return null;
  const host = value.slice(0, slash).toLowerCase();
  const rawPath = value.slice(slash + 1);
  if (!REPOSITORY_HOST.test(host) || !REPOSITORY_PATH.test(rawPath)) return null;
  const path = CASE_INSENSITIVE_PATH_HOSTS.has(host) ? rawPath.toLowerCase() : rawPath;
  return `${host}/${path}`;
}

// The system's separators: on POSIX `\` is a plain name character.
const LEADING_PATH_SEPARATORS = process.platform === 'win32' ? /^[/\\]+/u : /^\/+/u;

/**
 * One name for a file however it is reached: the real path, with links in
 * every existing directory followed. For a file that does not exist yet, its
 * nearest existing directory is resolved and the rest appended.
 */
// realpathSync.native: the JavaScript realpathSync resolves a link's target
// as text, so a link to `link/../name` that points back at itself by text
// never ends (UNS-5603).
export function canonicalFilePath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync.native(absolute);
  } catch {
    const parent = dirname(absolute);
    if (parent === absolute) return absolute;
    // Only the system's separators: on POSIX a leading `\` is part of the
    // name, and dropping it would name another file (UNS-5603).
    return join(canonicalFilePath(parent), absolute.slice(parent.length).replace(LEADING_PATH_SEPARATORS, ''));
  }
}
