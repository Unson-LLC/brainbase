// One-off migration of a local Graph entities export.
import { createHash } from 'node:crypto';
import { openSync, closeSync, fchmodSync, fsyncSync, lstatSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const mapping = JSON.parse(readFileSync(new URL('./item-405-mapping.json', import.meta.url), 'utf8'));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== '';
const requireCondition = (condition, message) => { if (!condition) throw new Error(message); };

function parseExport(bytes) {
  const document = JSON.parse(bytes);
  requireCondition(isObject(document) && Array.isArray(document.records), 'Expected Graph export with records array');
  const records = new Map();
  for (const record of document.records) {
    requireCondition(isObject(record) && nonEmpty(record.id), 'Missing entity ID');
    requireCondition(!records.has(record.id), `Duplicate entity: ${record.id}`);
    records.set(record.id, record);
  }
  requireCondition(records.size === 51, 'Expected exactly 51 philosophy records');
  for (const { id } of mapping) {
    const record = records.get(id);
    requireCondition(record?.entity_type === 'philosophy' && isObject(record.payload)
      && (record.payload.foundation === undefined || isObject(record.payload.foundation))
      && (record.member_of_project_ids === undefined || Array.isArray(record.member_of_project_ids)),
    `Missing or malformed philosophy: ${id}`);
  }
  return { document, records };
}

function summarize(record) {
  return {
    tier: record.payload.tier ?? null,
    status: record.payload.status,
    adoptionState: record.payload.foundation?.adoptionState ?? null,
    priority: record.payload.priority ?? null,
    project_code: record.project_code,
  };
}

function plan(bytes, mode, domains) {
  const { document, records } = parseExport(bytes);
  const globalProjectId = records.get(mapping[0].id).project_id;
  requireCondition(nonEmpty(globalProjectId), 'Missing global project ID');
  const staged = mapping.filter(({ tier, domain }) => tier && !domain).every(({ id, tier }) => {
    const { tier: currentTier, status, priority } = summarize(records.get(id));
    return currentTier === tier && status === 'active' && priority === (tier === 1 ? 'core' : 'recommended');
  });
  if (mode === 'full-retire') {
    requireCondition(isObject(domains), 'full-retire requires --domains with verified destination projects');
    const projectCodes = new Map();
    const projectIds = new Map();
    for (const { domain } of mapping.filter(({ domain }) => domain)) {
      const target = domains[domain];
      requireCondition(isObject(target) && nonEmpty(target.project_id) && nonEmpty(target.project_code)
        && target.project_code !== 'brainbase' && target.project_id !== globalProjectId
        && (domain !== 'baao' || target.project_code === 'baao'), `Invalid destination project for ${domain}`);
      requireCondition((projectCodes.get(target.project_code) ?? target.project_id) === target.project_id
        && (projectIds.get(target.project_id) ?? target.project_code) === target.project_code, 'Inconsistent destination project identity');
      projectCodes.set(target.project_code, target.project_id);
      projectIds.set(target.project_id, target.project_code);
    }
  }

  const changes = [];
  for (const { id, before, tier, domain, parents } of mapping) {
    const record = records.get(id);
    const old = summarize(record);
    const general = tier === 1 || tier === 2;
    requireCondition(record.project_code === 'brainbase' && record.project_id === globalProjectId
      && (record.lifecycle_status === undefined || record.lifecycle_status === 'active'), `Unexpected project or lifecycle: ${id}`);
    requireCondition((old.tier === before.tier && old.status === before.status) || (staged && general),
      `Census tier/status drift: ${id}`);

    if (general || (mode === 'full-retire' && domain)) {
      record.payload.tier = tier;
      record.payload.status = 'active';
      record.payload.priority = tier === 1 ? 'core' : 'recommended';
      const foundation = record.payload.foundation;
      if (foundation?.adoptionState === 'draft' && before.status === 'draft') foundation.adoptionState = 'approved';
      requireCondition(foundation?.adoptionState === undefined || foundation.adoptionState === 'approved',
        `Foundation adoption requires review: ${id}`);
    }
    if (mode === 'full-retire' && domain) {
      requireCondition(!Object.hasOwn(record.payload, 'acl') && !Object.hasOwn(record.payload, 'judgmentApplicability')
        && (record.member_of_project_ids?.length ?? 0) === 0, `Scoped or linked record requires host review: ${id}`);
      record.project_id = domains[domain].project_id;
      record.project_code = domains[domain].project_code;
    }
    if (mode === 'full-retire' && parents) {
      record.payload.status = 'retired';
      if (record.payload.priority === 'core') record.payload.priority = 'recommended';
    }
    changes.push({
      id,
      destination: parents ? 'retired' : `tier_${tier}`,
      ...(domain ? { domain } : {}),
      ...(parents ? { parents } : {}),
      before: old,
      after: summarize(record),
    });
  }

  const counts = Object.fromEntries(['tier_1', 'tier_2', 'tier_3', 'retired'].map((destination) =>
    [destination, changes.filter((change) => change.destination === destination).length]));
  return { after: Buffer.from(JSON.stringify(document, null, 2) + '\n'), changes, counts };
}

function durableWrite(path, bytes, mode) {
  const fd = openSync(path, 'wx', mode);
  try {
    writeFileSync(fd, bytes);
    fchmodSync(fd, mode);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function syncDirectory(path) {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function replaceExport(path, after, expected, mode) {
  const staging = mkdtempSync(join(dirname(path), '.item-405-'));
  try {
    const next = join(staging, basename(path));
    durableWrite(next, after, mode);
    requireCondition(digest(readFileSync(path)) === expected, 'Export changed during operation');
    renameSync(next, path);
    syncDirectory(dirname(path));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function main() {
  const { values } = parseArgs({ options: {
    input: { type: 'string' },
    domains: { type: 'string' },
    mode: { type: 'string' },
    snapshot: { type: 'string' },
    rollback: { type: 'string' },
    'dry-run': { type: 'boolean' },
    apply: { type: 'boolean' },
    confirm: { type: 'string' },
  } });
  const { input, apply, confirm, rollback, snapshot } = values;
  const mode = values.mode ?? 'tier-only';
  requireCondition(input && ['tier-only', 'full-retire'].includes(mode), 'Use --input with --mode tier-only or full-retire');
  requireCondition(!apply || (!values['dry-run'] && confirm === 'ITEM-405-LOCAL-EXPORT'),
    'Writes require --apply --confirm ITEM-405-LOCAL-EXPORT');
  requireCondition(rollback ? !values.mode && !values.domains && !snapshot : Boolean(snapshot) === Boolean(apply),
    'Apply needs a new --snapshot path; --rollback accepts only the existing snapshot');
  requireCondition(lstatSync(input).isFile(), 'Input must be a regular local file');
  const path = realpathSync(input);
  const lock = `${path}.item-405.lock`;
  if (apply) closeSync(openSync(lock, 'wx', 0o600));
  try {
    const before = readFileSync(path);
    const beforeSha = digest(before);
    const permissions = lstatSync(path).mode & 0o777;
    if (rollback) {
      const saved = JSON.parse(readFileSync(rollback, 'utf8'));
      requireCondition(saved.item === 405 && saved.path === path && saved.after_sha256 === beforeSha,
        'Snapshot does not match the current export');
      const original = Buffer.from(saved.before_base64, 'base64');
      requireCondition(digest(original) === saved.before_sha256, 'Snapshot original bytes failed integrity check');
      parseExport(original);
      if (apply) replaceExport(path, original, beforeSha, permissions);
      console.log(JSON.stringify({ operation: 'rollback', applied: !!apply, restored_sha256: saved.before_sha256 }));
      return;
    }
    const domains = values.domains ? JSON.parse(readFileSync(values.domains, 'utf8')) : undefined;
    const { after, changes, counts } = plan(before, mode, domains);
    const afterSha = digest(after);
    if (apply) {
      durableWrite(resolve(snapshot), JSON.stringify({
        item: 405,
        path,
        before_sha256: beforeSha,
        after_sha256: afterSha,
        before_base64: before.toString('base64'),
      }) + '\n', 0o600);
      syncDirectory(dirname(resolve(snapshot)));
      replaceExport(path, after, beforeSha, permissions);
    }
    console.log(JSON.stringify({
      operation: mode, applied: !!apply, total: changes.length, missing: 0, duplicates: 0,
      counts, changed: changes.filter(({ before, after }) => JSON.stringify(before) !== JSON.stringify(after)).length,
      before_sha256: beforeSha, after_sha256: afterSha, changes,
    }, null, 2));
  } finally {
    if (apply) rmSync(lock);
  }
}

try {
  main();
} catch (error) {
  // Avoid printing file excerpts from JSON parser errors.
  console.error(error instanceof SyntaxError ? 'Malformed JSON input' : error.message);
  process.exitCode = 1;
}
