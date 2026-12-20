import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

/**
 * Hash-pinned loader for judgment harness modules.
 *
 * A consumer that adopts a Brainbase judgment module from a packed artifact
 * (`npm pack` tarball) instead of a floating `node_modules` copy can load it
 * here. The loader binds the SHA-256 pin to the exact bytes it extracts, only
 * resolves module specifiers and package-relative files from explicit
 * allowlists, rejects links / special tar entries / path escapes, and checks
 * the required export contract before returning the module.
 *
 * Optional ports:
 * - `verifier`: an extra artifact check (signature, manifest, provenance).
 *   Throwing or returning `false` fails closed; the module is never imported.
 * - `importModule`: replaces the dynamic import of the extracted file.
 *
 * This module never runs install hooks, never reads environment variables and
 * never downloads anything. Error codes intentionally keep the
 * `judgment_event_oss_*` names used by existing consumer adapters.
 */

const TAR_BLOCK_BYTES = 512;
const MAX_TAR_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_TAR_ENTRIES = 4096;

export interface JudgmentVerifiedModuleContract {
  readonly moduleRelativePath: string;
  readonly requiredExports: readonly string[];
}

/** Public judgment harness subpaths that may be loaded from a pinned pack. */
export const JUDGMENT_HARNESS_VERIFIED_MODULES: Readonly<Record<string, JudgmentVerifiedModuleContract>> = Object.freeze({
  '@unson/brainbase-mcp/judgment-event-outbox': Object.freeze({
    moduleRelativePath: 'dist/judgment-event-outbox.js',
    requiredExports: Object.freeze([
      'enqueueJudgmentKnowledgeEvent',
      'resolveJudgmentKnowledgeEventOutboxPaths',
      'deliverJudgmentKnowledgeEventOutbox',
      'summarizeJudgmentKnowledgeEventOutbox'
    ])
  }),
  '@unson/brainbase-mcp/judgment-host': Object.freeze({
    moduleRelativePath: 'dist/judgment-host.js',
    requiredExports: Object.freeze(['resolveLocalJudgment'])
  }),
  '@unson/brainbase-mcp/judgment-runtime-resolution': Object.freeze({
    moduleRelativePath: 'dist/judgment-runtime-resolution.js',
    requiredExports: Object.freeze(['validateManifestLock', 'validateManifest', 'validateRuntimeInput', 'classify', 'selectedDags'])
  }),
  '@unson/brainbase-mcp/judgment-lifecycle-core': Object.freeze({
    moduleRelativePath: 'dist/judgment-lifecycle-core.js',
    requiredExports: Object.freeze(['createJudgmentLifecycleCore'])
  })
});

export interface JudgmentVerifiedPackageContext {
  readonly packageBytes: Buffer;
  readonly actualSha256: string;
  readonly moduleSpecifier: string;
  readonly moduleRelativePath: string;
  /** Normalized archive entry names, e.g. `package/dist/judgment-host.js`. */
  readonly entries: readonly string[];
}

export type JudgmentVerifiedPackageVerifier =
  (context: JudgmentVerifiedPackageContext) => void | boolean | Promise<void | boolean>;

export type JudgmentVerifiedModuleImporter = (modulePath: string) => Promise<unknown>;

export interface LoadVerifiedPackageModuleOptions {
  packageTarball?: string;
  packageBytes?: Uint8Array;
  expectedSha256?: string;
  moduleSpecifier?: string;
  allowedModuleSpecifiers?: readonly string[];
  moduleRelativePath?: string;
  allowedModuleRelativePaths?: readonly string[];
  requiredExports?: readonly string[];
  /** Optional additional artifact check. Fail-closed on throw or `false`. */
  verifier?: JudgmentVerifiedPackageVerifier;
  /** Optional import port. Defaults to a dynamic `import()` of the file URL. */
  importModule?: JudgmentVerifiedModuleImporter;
}

export interface JudgmentVerifiedModuleLoaderError extends Error {
  code?: string;
  expected_sha256?: string;
  actual_sha256?: string;
}

function loaderError(message: string, code: string = message, extra: Record<string, unknown> = {}): JudgmentVerifiedModuleLoaderError {
  const { cause, ...rest } = extra;
  const error = (cause === undefined ? new Error(message) : new Error(message, { cause })) as JudgmentVerifiedModuleLoaderError;
  error.code = code;
  Object.assign(error, rest);
  return error;
}

function tarText(buffer: Buffer, offset: number, length: number): string {
  return buffer.subarray(offset, offset + length).toString('utf8').replace(/\0.*$/su, '').trim();
}

function tarSize(buffer: Buffer, offset: number): number {
  const value = tarText(buffer, offset, 12);
  if (!value) return 0;
  if (!/^[0-7]+$/u.test(value)) throw loaderError('judgment_event_oss_tar_size_invalid', 'judgment_event_oss_tar_invalid');
  const size = Number.parseInt(value, 8);
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_TAR_ENTRY_BYTES) {
    throw loaderError('judgment_event_oss_tar_entry_too_large', 'judgment_event_oss_tar_invalid');
  }
  return size;
}

function archiveEntryPath(rawName: string): string {
  if (!rawName || rawName.includes('\0') || rawName.includes('\\') || rawName.startsWith('/')) {
    throw loaderError('judgment_event_oss_tar_path_invalid', 'judgment_event_oss_tar_invalid');
  }
  const withoutTrailingSlash = rawName.replace(/\/+$/u, '');
  if (!withoutTrailingSlash) return '';
  const parts = withoutTrailingSlash.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw loaderError('judgment_event_oss_tar_path_invalid', 'judgment_event_oss_tar_invalid');
  }
  const normalized = posix.normalize(withoutTrailingSlash);
  if (normalized === '.' || normalized.startsWith('../') || normalized.includes('/../') || posix.isAbsolute(normalized)) {
    throw loaderError('judgment_event_oss_tar_path_escape', 'judgment_event_oss_tar_invalid');
  }
  return normalized;
}

interface ArchiveEntry {
  name: string;
  directory: boolean;
  data: Buffer;
}

function parseArchive(packageBytes: Buffer): ArchiveEntry[] {
  let archive: Buffer;
  try {
    archive = gunzipSync(packageBytes);
  } catch (error) {
    throw loaderError('judgment_event_oss_tar_gzip_invalid', 'judgment_event_oss_tar_invalid', { cause: error });
  }
  const entries: ArchiveEntry[] = [];
  const names = new Set<string>();
  let offset = 0;
  let zeroBlocks = 0;
  while (offset + TAR_BLOCK_BYTES <= archive.length) {
    const header = archive.subarray(offset, offset + TAR_BLOCK_BYTES);
    offset += TAR_BLOCK_BYTES;
    if (header.every((value) => value === 0)) {
      zeroBlocks += 1;
      if (zeroBlocks >= 2) break;
      continue;
    }
    zeroBlocks = 0;
    if (entries.length >= MAX_TAR_ENTRIES) {
      throw loaderError('judgment_event_oss_tar_too_many_entries', 'judgment_event_oss_tar_invalid');
    }
    const name = archiveEntryPath(tarText(header, 0, 100));
    const prefix = tarText(header, 345, 155);
    const fullName = archiveEntryPath(prefix ? `${prefix}/${name}` : name);
    const type = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
    const size = tarSize(header, 124);
    const linkName = tarText(header, 157, 100);
    const dataEnd = offset + size;
    if (dataEnd > archive.length) {
      throw loaderError('judgment_event_oss_tar_truncated', 'judgment_event_oss_tar_invalid');
    }
    if (!fullName) {
      if (size !== 0 || type !== '5') throw loaderError('judgment_event_oss_tar_path_invalid', 'judgment_event_oss_tar_invalid');
    } else if (names.has(fullName)) {
      throw loaderError('judgment_event_oss_tar_duplicate_path', 'judgment_event_oss_tar_invalid');
    } else if (type !== '0' && type !== '5') {
      // Symlink, hardlink, device, FIFO, PAX and GNU long-name records are
      // rejected before extraction so an archive cannot escape the root.
      throw loaderError(
        linkName ? 'judgment_event_oss_tar_link_not_allowed' : 'judgment_event_oss_tar_entry_type_not_allowed',
        'judgment_event_oss_tar_invalid'
      );
    } else {
      names.add(fullName);
      entries.push({ name: fullName, directory: type === '5', data: archive.subarray(offset, dataEnd) });
    }
    offset += Math.ceil(size / TAR_BLOCK_BYTES) * TAR_BLOCK_BYTES;
  }
  if (zeroBlocks < 2) throw loaderError('judgment_event_oss_tar_end_missing', 'judgment_event_oss_tar_invalid');
  return entries;
}

function escapes(relativePath: string): boolean {
  return relativePath === '..' || relativePath.startsWith(`..${sep}`);
}

function extractVerifiedPackage(
  entries: readonly ArchiveEntry[],
  normalizedSha256: string,
  moduleRelativePath: string
): { modulePath: string; extractionRoot: string } {
  const extractionRoot = mkdtempSync(join(tmpdir(), `brainbase-judgment-oss-${normalizedSha256}-`));
  const rootRealPath = realpathSync(extractionRoot);
  try {
    for (const entry of entries) {
      const target = resolve(extractionRoot, entry.name);
      const relativeTarget = relative(extractionRoot, target);
      if (!relativeTarget || escapes(relativeTarget)) {
        throw loaderError('judgment_event_oss_tar_path_escape', 'judgment_event_oss_tar_invalid');
      }
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      if (entry.directory) {
        mkdirSync(target, { recursive: true, mode: 0o700 });
        continue;
      }
      if (existsSync(target) && lstatSync(target).isSymbolicLink()) {
        throw loaderError('judgment_event_oss_tar_symlink_escape', 'judgment_event_oss_tar_invalid');
      }
      writeFileSync(target, entry.data, { mode: 0o600, flag: 'wx' });
      if (escapes(relative(rootRealPath, realpathSync(target)))) {
        throw loaderError('judgment_event_oss_tar_symlink_escape', 'judgment_event_oss_tar_invalid');
      }
    }
    const packageJson = entries.find((entry) => entry.name === 'package/package.json');
    const packageRoot = packageJson ? join(extractionRoot, 'package') : null;
    if (!packageRoot || !existsSync(packageRoot)) {
      throw loaderError('judgment_event_oss_package_root_missing', 'judgment_event_oss_package_invalid');
    }
    const packageRootRealPath = realpathSync(packageRoot);
    if (escapes(relative(rootRealPath, packageRootRealPath))) {
      throw loaderError('judgment_event_oss_package_root_escape', 'judgment_event_oss_package_invalid');
    }
    const modulePath = resolve(packageRoot, moduleRelativePath);
    if (!existsSync(modulePath) || !lstatSync(modulePath).isFile()) {
      throw loaderError('judgment_event_oss_module_file_missing', 'judgment_event_oss_package_invalid');
    }
    const moduleRealPath = realpathSync(modulePath);
    if (escapes(relative(packageRootRealPath, moduleRealPath))) {
      throw loaderError('judgment_event_oss_module_path_escape', 'judgment_event_oss_package_invalid');
    }
    return { modulePath: moduleRealPath, extractionRoot };
  } catch (error) {
    try { rmSync(extractionRoot, { recursive: true, force: true }); } catch { /* best effort */ }
    throw error;
  }
}

const defaultImportModule: JudgmentVerifiedModuleImporter = (modulePath) => import(pathToFileURL(modulePath).href);

/**
 * Load one module from an immutable, hash-pinned npm pack. Callers must pass
 * explicit module-specifier and relative-file allowlists.
 */
export async function loadVerifiedPackageModule(
  options: LoadVerifiedPackageModuleOptions = {}
): Promise<Record<string, unknown>> {
  const {
    packageTarball,
    packageBytes,
    expectedSha256,
    moduleSpecifier,
    allowedModuleSpecifiers,
    moduleRelativePath,
    allowedModuleRelativePaths,
    requiredExports,
    verifier,
    importModule = defaultImportModule
  } = options;
  if ((!packageTarball && !packageBytes) || !expectedSha256) {
    throw loaderError('judgment_event_oss_package_pin_required');
  }
  const normalizedSha256 = String(expectedSha256).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/u.test(normalizedSha256)) {
    throw loaderError('judgment_event_oss_package_sha256_invalid');
  }
  if (verifier !== undefined && typeof verifier !== 'function') {
    throw loaderError('judgment_event_oss_package_verifier_invalid');
  }
  if (typeof importModule !== 'function') {
    throw loaderError('judgment_event_oss_module_importer_invalid');
  }
  let verifiedBytes: Buffer;
  let actualSha256: string;
  try {
    const raw = packageBytes ?? readFileSync(packageTarball as string);
    verifiedBytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    actualSha256 = createHash('sha256').update(verifiedBytes).digest('hex');
  } catch (error) {
    throw loaderError('judgment_event_oss_package_read_failed', 'judgment_event_oss_package_read_failed', { cause: error });
  }
  if (actualSha256 !== normalizedSha256) {
    throw loaderError('judgment_event_oss_package_sha256_mismatch', 'judgment_event_oss_package_sha256_mismatch', {
      expected_sha256: normalizedSha256,
      actual_sha256: actualSha256
    });
  }
  if (typeof moduleSpecifier !== 'string'
    || !Array.isArray(allowedModuleSpecifiers)
    || !allowedModuleSpecifiers.includes(moduleSpecifier)) {
    throw loaderError('judgment_event_oss_module_specifier_invalid');
  }
  if (typeof moduleRelativePath !== 'string'
    || !Array.isArray(allowedModuleRelativePaths)
    || !allowedModuleRelativePaths.includes(moduleRelativePath)) {
    throw loaderError('judgment_event_oss_module_path_invalid');
  }
  let normalizedModuleRelativePath: string;
  try {
    normalizedModuleRelativePath = archiveEntryPath(moduleRelativePath);
  } catch (error) {
    throw loaderError('judgment_event_oss_module_path_invalid', 'judgment_event_oss_module_path_invalid', { cause: error });
  }
  if (normalizedModuleRelativePath !== moduleRelativePath) {
    throw loaderError('judgment_event_oss_module_path_invalid');
  }
  if (!Array.isArray(requiredExports) || requiredExports.some((name) => typeof name !== 'string')) {
    throw loaderError('judgment_event_oss_module_contract_invalid');
  }
  const entries = parseArchive(verifiedBytes);
  if (verifier) {
    let accepted: void | boolean;
    try {
      accepted = await verifier(Object.freeze({
        packageBytes: verifiedBytes,
        actualSha256,
        moduleSpecifier,
        moduleRelativePath: normalizedModuleRelativePath,
        entries: Object.freeze(entries.map((entry) => entry.name))
      }));
    } catch (error) {
      throw loaderError('judgment_event_oss_package_verifier_rejected', 'judgment_event_oss_package_verifier_rejected', { cause: error });
    }
    if (accepted === false) throw loaderError('judgment_event_oss_package_verifier_rejected');
  }
  const extracted = extractVerifiedPackage(entries, normalizedSha256, normalizedModuleRelativePath);
  let loaded: unknown;
  try {
    loaded = await importModule(extracted.modulePath);
  } catch (error) {
    throw loaderError('judgment_event_oss_module_load_failed', 'judgment_event_oss_module_load_failed', { cause: error });
  } finally {
    try { rmSync(extracted.extractionRoot, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  const module = loaded as Record<string, unknown> | null | undefined;
  if (!module || requiredExports.some((name) => typeof module[name] !== 'function')) {
    throw loaderError('judgment_event_oss_module_contract_invalid');
  }
  return module;
}

export interface LoadVerifiedJudgmentHarnessModuleOptions
  extends Omit<LoadVerifiedPackageModuleOptions,
    'allowedModuleSpecifiers' | 'moduleRelativePath' | 'allowedModuleRelativePaths' | 'requiredExports'> {
  moduleSpecifier: string;
  /** Optional manifest override. Defaults to `JUDGMENT_HARNESS_VERIFIED_MODULES`. */
  manifest?: Readonly<Record<string, JudgmentVerifiedModuleContract>>;
  /** Additional required exports on top of the manifest contract. */
  requiredExports?: readonly string[];
}

/** Load a judgment harness subpath using the manifest as the only allowlist. */
export async function loadVerifiedJudgmentHarnessModule(
  options: LoadVerifiedJudgmentHarnessModuleOptions
): Promise<Record<string, unknown>> {
  const { manifest = JUDGMENT_HARNESS_VERIFIED_MODULES, requiredExports = [], moduleSpecifier, ...rest } = options;
  const contract = Object.prototype.hasOwnProperty.call(manifest, moduleSpecifier) ? manifest[moduleSpecifier] : undefined;
  if (!contract) throw loaderError('judgment_event_oss_module_specifier_invalid');
  return loadVerifiedPackageModule({
    ...rest,
    moduleSpecifier,
    allowedModuleSpecifiers: [moduleSpecifier],
    moduleRelativePath: contract.moduleRelativePath,
    allowedModuleRelativePaths: [contract.moduleRelativePath],
    requiredExports: [...new Set([...contract.requiredExports, ...requiredExports])]
  });
}
