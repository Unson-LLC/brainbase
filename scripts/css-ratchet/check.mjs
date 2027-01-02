#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readDiff } from './git.mjs';
import { fixes } from './css.mjs';
import { cssSource, markupSource, scriptSource } from './source.mjs';

const tokenPath = 'ui/brainbase-tokens.css';
// Opening comment of the OSS token file. The merge base must already hold it, so
// a change cannot gain the exemption merely by adding a file with the same path,
// basename or comment.
const ossTokenContract = /^\/\*\n \* Brainbase shared UI-token contract \(/;
const sharedSheets = new Set([
  tokenPath, 'ui/workspace-kit.css', 'ui/graph-view-shared.css', 'ui/local-web-shell.css',
]);
const ossGenerated = new Set(['ui/project-graph-vendor.js', 'ui/world/world-vendor.js']);
const orgBasecoatInput = 'apps/web/meeting-triage-basecoat/input.css';
const scopes = {
  oss: (path) => /^(?:ui|src)\//.test(path) && !ossGenerated.has(path),
  organization: (path) => path === 'apps/web/server.mjs' || path === orgBasecoatInput ||
    (path.startsWith('apps/web/public/') && path !== 'apps/web/public/meeting-triage-basecoat.css'),
  unson: (path) => path.startsWith('public/') ||
    path === 'server.js' || path === 'server/bootstrap/static-routes.js',
};

function sourceKind(path, scope) {
  if (!scopes[scope](path)) return;
  if (/\.css$/i.test(path)) return 'css';
  if (/\.html?$/i.test(path)) return 'html';
  if (/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path)) return 'script';
}

function context(file, source, ranges, today, diagnostics) {
  const lines = [0];
  for (const match of source.matchAll(/\n/g)) lines.push(match.index + match[0].length);
  function line(offset) {
    let lo = 0;
    let hi = lines.length;
    while (lo + 1 < hi) {
      const midpoint = Math.floor((lo + hi) / 2);
      if (lines[midpoint] > offset) hi = midpoint;
      else lo = midpoint;
    }
    return lo + 1;
  }

  const seen = new Set();
  function report(rule, at, hint) {
    const key = `${at}: ${rule}: ${hint}`;
    if (seen.has(key)) return;
    diagnostics.push(`${JSON.stringify(file)}:${key}`);
    seen.add(key);
  }

  const waivers = [];
  const touched = ([first, last]) => ranges.some(([start, end]) => first <= end && start <= last);
  function waiver(text, first, last) {
    const trimmed = text.trim();
    if (!/^bb-css-allow\b/.test(trimmed)) return;
    const match = /^bb-css-allow ([a-z-]+) reason="([^"\r\n]+)" until=(\d{4}-\d{2}-\d{2}) approval=(?:UNS-[1-9]\d*|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*(?:#(?:pullrequestreview|issuecomment)-[1-9]\d*)?)$/.exec(trimmed);
    const [, rule, reason, until] = match ?? [];
    const date = new Date(`${until}T00:00:00Z`);
    const valid = match && Object.hasOwn(fixes, rule) &&
      reason.trim().length >= 8 && !/^(?:TODO|TBD|FIXME|placeholder|理由|テスト|exception)\b/i.test(reason.trim()) &&
      !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === until && until >= today;
    const record = { rule, span: [first, last], valid, used: false };
    waivers.push(record);
    return record;
  }

  function active(span, records = [], extra) {
    return touched(span) || (extra && touched(extra)) || records.some((record) => record && touched(record.span));
  }

  function emit(rule, span, records = [], extra) {
    if (!active(span, records, extra)) return;
    const exception = records.find((record) => record?.rule === rule && !record.used && record.valid);
    if (exception) exception.used = true;
    else report(rule, span[0], fixes[rule]);
    for (const record of records) {
      if (record) record.inspected = true;
      if (record && !record.valid) report('exception', record.span[0], 'Supply one rule, a concrete reason, a current UTC expiry and a human approval reference.');
    }
  }

  function finish() {
    for (const record of waivers) {
      if (!record.used && (record.inspected || touched(record.span))) {
        report('exception', record.span[0], record.valid
          ? 'Place the exception immediately before the matching violation.'
          : 'Supply one rule, a concrete reason, a current UTC expiry and a human approval reference.');
      }
    }
  }
  return {
    file, line, active, emit, waiver, finish,
    span: (start, end) => [line(start), line(Math.max(start, end - 1))],
  };
}

async function check({ repo, base, head, scope }) {
  const { mergeBase, changes, read, previous } = readDiff(repo, base, head);
  const diagnostics = [];
  const today = new Date().toISOString().slice(0, 10);
  let files = 0;
  for (const change of changes) {
    const kind = sourceKind(change.path, scope);
    if (!kind) continue;
    const previousKind = sourceKind(change.oldPath, scope);
    const changedOwnership = change.status === 'R' && (previousKind !== kind ||
      (scope === 'oss' && (sharedSheets.has(change.path) || sharedSheets.has(change.oldPath))));
    const untrackedBefore = change.status === 'A' || change.status === 'T' || changedOwnership;
    const canonical = scope === 'oss' && change.path === tokenPath &&
      ossTokenContract.test(previous(change) ?? '');
    const sheet = kind === 'css' && untrackedBefore && !canonical;
    try {
      const { source, ranges } = read(change, untrackedBefore);
      const ctx = context(change.path, source, ranges, today, diagnostics);
      if (kind === 'css') cssSource(source, change.path, ctx, 0, { canonical, sheet });
      else if (kind === 'html') markupSource(source, ctx);
      else await scriptSource(source, ctx, change.path);
      ctx.finish();
      files++;
    } catch (error) {
      diagnostics.push(`${JSON.stringify(change.path)}: input: ${error.message}`);
    }
  }
  for (const diagnostic of diagnostics) console.error(diagnostic);
  console.log(`CSS ratchet ${diagnostics.length ? 'FAIL' : 'PASS'} (scope=${scope}, base=${base}, merge-base=${mergeBase}, head=${head}, files=${files}, diagnostics=${diagnostics.length})`);
  return diagnostics.length ? 1 : 0;
}

try {
  const { values } = parseArgs({ options: {
    repo: { type: 'string' }, base: { type: 'string' },
    head: { type: 'string' }, scope: { type: 'string' },
  } });
  if (!values.repo || !values.base || !values.head || !Object.hasOwn(scopes, values.scope)) {
    throw new Error(`Usage: node check.mjs --repo <worktree-root> --scope <${Object.keys(scopes).join('|')}> --base <full-sha> --head <full-sha>`);
  }
  process.exitCode = await check(values);
} catch (error) {
  console.error(`CSS ratchet input: ${error.message}`);
  process.exitCode = 2;
}
