import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('loads a new lazy minutes screen after the unqualified old kit is already cached', () => {
  const dir = mkdtempSync(join(tmpdir(), 'minutes-module-cache-'));
  try {
    mkdirSync(join(dir, 'meeting-minutes'));
    writeFileSync(join(dir, 'meeting-minutes/normalize.js'), readFileSync(new URL('../../ui/meeting-minutes/normalize.js', import.meta.url)));
    writeFileSync(join(dir, 'meeting-minutes/create-form.js'), readFileSync(new URL('../../ui/meeting-minutes/create-form.js', import.meta.url)));
    writeFileSync(join(dir, 'meeting-minutes/detail-view.js'), readFileSync(new URL('../../ui/meeting-minutes/detail-view.js', import.meta.url)));
    writeFileSync(join(dir, 'meeting-minutes/reading-layout.js'), readFileSync(new URL('../../ui/meeting-minutes/reading-layout.js', import.meta.url)));
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(join(dir, 'workspace-kit.js'), 'export const oldKit = true;');
    writeFileSync(join(dir, 'fresh-kit.txt'), readFileSync(new URL('../../ui/workspace-kit.js', import.meta.url)));
    writeFileSync(join(dir, 'meeting-minutes.js'), readFileSync(new URL('../../ui/meeting-minutes.js', import.meta.url)));
    writeFileSync(join(dir, 'meeting-minutes-page.js'), readFileSync(new URL('../../ui/meeting-minutes-page.js', import.meta.url)));
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { readFileSync, writeFileSync } from 'node:fs';
      import assert from 'node:assert/strict';
      const old = await import('./workspace-kit.js');
      assert.equal(old.oldKit, true);
      writeFileSync('workspace-kit.js', readFileSync('fresh-kit.txt'));
      const minutes = await import('./meeting-minutes.js');
      assert.deepEqual(Object.keys(minutes), ['MEETING_MINUTES_UI_CONTRACT_VERSION', 'createMeetingMinutesUI', 'default']);
      assert.equal(minutes.MEETING_MINUTES_UI_CONTRACT_VERSION, 'brainbase.meeting-minutes-ui.v1');
      assert.equal(minutes.default, minutes.createMeetingMinutesUI);
      assert.equal(typeof minutes.createMeetingMinutesUI, 'function');
      assert.equal((await import('./workspace-kit.js')).oldKit, true);
      const fresh = await import('./workspace-kit.js?capability=search-band-v1');
      assert.equal(typeof fresh.workspaceSearchBand, 'function');
      assert.equal(typeof fresh.workspaceCombobox, 'function');
      writeFileSync('baseline-kit.js', readFileSync('fresh-kit.txt'));
      const baseline = await import('./baseline-kit.js');
      const element = () => ({ className: '', attributes: {}, children: [],
        classList: { add() {} }, setAttribute(k, v) { this.attributes[k] = String(v); },
        append(...nodes) { this.children.push(...nodes); }, addEventListener() {} });
      const doc = { createElement: element, body: element() };
      const originalDrawer = baseline.workspaceDetailDrawer(doc, { title: 'Host detail' });
      const freshDrawer = fresh.workspaceDetailDrawer(doc, { title: 'Meeting detail' });
      const originalId = originalDrawer.dialog.attributes['aria-labelledby'];
      const freshId = freshDrawer.dialog.attributes['aria-labelledby'];
      assert.notEqual(freshId, originalId);
      assert.equal(freshDrawer.dialog.children[0].children[0].attributes.id, freshId);
    `], { cwd: dir, encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Each case caches a page module from before formatListCount existed under the URL an older
// screen used, then checks that the current screen loads its own copy by the new capability URL.
const OLD_PAGE_CASES = [
  { name: 'without listCountNote', cachedUrl: './meeting-minutes-page.js', strip: ['listCountNote', 'formatListCount', 'mergeTotalCount', 'normalizeTotalCount', 'knownListTotal'] },
  { name: 'with listCountNote but without total_count support', cachedUrl: './meeting-minutes-page.js?capability=list-count-note-v1', strip: ['formatListCount', 'mergeTotalCount', 'normalizeTotalCount', 'knownListTotal'] },
  { name: 'with hideConfirmationState but without total_count support', cachedUrl: './meeting-minutes-page.js?capability=hide-confirmation-state-v1', strip: ['formatListCount', 'mergeTotalCount', 'normalizeTotalCount', 'knownListTotal'] },
];

it.each(OLD_PAGE_CASES)('loads the minutes screen after a page module $name is already cached', ({ cachedUrl, strip }) => {
  const dir = mkdtempSync(join(tmpdir(), 'minutes-page-module-cache-'));
  try {
    const page = readFileSync(new URL('../../ui/meeting-minutes-page.js', import.meta.url), 'utf8');
    // The old module keeps every other export, so only the added names are missing.
    let oldPage = page;
    for (const name of strip) {
      const next = oldPage.replace(`export function ${name}(`, `function ${name}(`);
      expect(next).not.toBe(oldPage);
      oldPage = next;
    }
    mkdirSync(join(dir, 'meeting-minutes'));
    writeFileSync(join(dir, 'meeting-minutes/normalize.js'), readFileSync(new URL('../../ui/meeting-minutes/normalize.js', import.meta.url)));
    writeFileSync(join(dir, 'meeting-minutes/create-form.js'), readFileSync(new URL('../../ui/meeting-minutes/create-form.js', import.meta.url)));
    writeFileSync(join(dir, 'meeting-minutes/detail-view.js'), readFileSync(new URL('../../ui/meeting-minutes/detail-view.js', import.meta.url)));
    writeFileSync(join(dir, 'meeting-minutes/reading-layout.js'), readFileSync(new URL('../../ui/meeting-minutes/reading-layout.js', import.meta.url)));
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(join(dir, 'meeting-minutes-page.js'), oldPage);
    writeFileSync(join(dir, 'fresh-page.txt'), page);
    for (const file of ['workspace-kit.js', 'meeting-minutes.js']) {
      writeFileSync(join(dir, file), readFileSync(new URL(`../../ui/${file}`, import.meta.url)));
    }
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { readFileSync, writeFileSync } from 'node:fs';
      import assert from 'node:assert/strict';
      const cachedUrl = ${JSON.stringify(cachedUrl)};
      const old = await import(cachedUrl);
      assert.equal(old.formatListCount, undefined);
      writeFileSync('meeting-minutes-page.js', readFileSync('fresh-page.txt'));
      const minutes = await import('./meeting-minutes.js');
      assert.equal(typeof minutes.createMeetingMinutesUI, 'function');
      assert.equal((await import(cachedUrl)).formatListCount, undefined);
      const fresh = await import('./meeting-minutes-page.js?capability=total-count-v1');
      assert.equal(typeof fresh.formatListCount, 'function');
      assert.equal(typeof fresh.mergeTotalCount, 'function');
      assert.equal(typeof fresh.listCountNote, 'function');
      assert.equal(typeof fresh.createMinutesPage, 'function');
    `], { cwd: dir, encoding: 'utf8', timeout: 15_000 });
    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 20_000);

it('loads the minutes screen after stale page and detail modules without hideConfirmationState are cached', () => {
  const dir = mkdtempSync(join(tmpdir(), 'minutes-hide-confirmation-cache-'));
  try {
    mkdirSync(join(dir, 'meeting-minutes'));
    const ui = name => readFileSync(new URL(`../../ui/${name}`, import.meta.url));
    for (const file of ['meeting-minutes/normalize.js', 'meeting-minutes/create-form.js', 'meeting-minutes/reading-layout.js', 'workspace-kit.js', 'meeting-minutes.js']) writeFileSync(join(dir, file), ui(file));
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    // A tab that opened an earlier build holds modules that ignore the new argument.
    writeFileSync(join(dir, 'meeting-minutes-page.js'), 'export const stale = true;');
    writeFileSync(join(dir, 'meeting-minutes/detail-view.js'), 'export const stale = true;');
    writeFileSync(join(dir, 'fresh-page.txt'), ui('meeting-minutes-page.js'));
    writeFileSync(join(dir, 'fresh-detail.txt'), ui('meeting-minutes/detail-view.js'));
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { readFileSync, writeFileSync } from 'node:fs';
      import assert from 'node:assert/strict';
      assert.equal((await import('./meeting-minutes-page.js')).stale, true);
      assert.equal((await import('./meeting-minutes/detail-view.js')).stale, true);
      writeFileSync('meeting-minutes-page.js', readFileSync('fresh-page.txt'));
      writeFileSync('meeting-minutes/detail-view.js', readFileSync('fresh-detail.txt'));
      const minutes = await import('./meeting-minutes.js');
      assert.equal(typeof minutes.createMeetingMinutesUI, 'function');
      assert.equal((await import('./meeting-minutes-page.js')).stale, true);
      assert.equal((await import('./meeting-minutes/detail-view.js')).stale, true);
      assert.equal(typeof (await import('./meeting-minutes-page.js?capability=total-count-v1')).createMinutesPage, 'function');
      assert.equal(typeof (await import('./meeting-minutes/detail-view.js?capability=hide-confirmation-state-v1')).createMeetingDetailView, 'function');
    `], { cwd: dir, encoding: 'utf8', timeout: 15_000 });
    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 20_000);

it('imports the page module by the total-count capability URL', () => {
  const source = readFileSync(new URL('../../ui/meeting-minutes.js', import.meta.url), 'utf8');
  expect(source).toContain("from './meeting-minutes-page.js?capability=total-count-v1'");
  expect(source).not.toContain('meeting-minutes-page.js?capability=list-count-note-v1');
});

// Exports that ui/meeting-minutes/normalize.js already had before the reading layout existed.
// A host or tab that still holds that older file must keep loading the screen.
const NORMALIZE_BASELINE = ['isRecord', 'text', 'formatClock', 'formatMonthDay', 'formatStamp', 'dayHeading', 'dateKey', 'httpUrl', 'CONNECTION_ROWS', 'normalizeConnections', 'normalizeParticipants', 'normalizeCandidateList', 'meetingTiming', 'unscheduledLabel', 'updatedTime', 'sortMeetings', 'participantsOf', 'matchesFilters', 'formatActionError', 'loadErrorMessage', 'sourceLabel', 'withoutRepeatedTitle', 'detailVersions', 'versionLabel', 'PERSON_ID_PATTERN', 'confirmationDetail', 'versionState', 'creatorFact', 'historyStamp', 'historySecondLine', 'listedVersionNumber', 'listState'];

it('imports only the pre-existing normalize.js exports and no static reading-layout import', () => {
  for (const file of ['meeting-minutes.js', 'meeting-minutes/detail-view.js', 'meeting-minutes/create-form.js']) {
    const source = readFileSync(new URL(`../../ui/${file}`, import.meta.url), 'utf8');
    for (const match of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.{1,2}\/(?:meeting-minutes\/)?normalize\.js[^']*'/g)) {
      const names = match[1].split(',').map(name => name.trim().split(/\s+as\s+/)[0]).filter(Boolean);
      expect(names.filter(name => !NORMALIZE_BASELINE.includes(name)), file).toEqual([]);
    }
    expect(source, file).not.toMatch(/^import[^\n]*reading-layout/m);
  }
});

it('loads the minutes screen with the original normalize.js and without reading-layout.js being served', () => {
  const dir = mkdtempSync(join(tmpdir(), 'minutes-old-host-'));
  try {
    mkdirSync(join(dir, 'meeting-minutes'));
    const ui = name => readFileSync(new URL(`../../ui/${name}`, import.meta.url), 'utf8');
    // An older normalize.js keeps only the baseline exports.
    const old = ui('meeting-minutes/normalize.js');
    const exported = [...old.matchAll(/^export (?:function|const) ([A-Za-z_]+)/gm)].map(match => match[1]);
    expect(exported.filter(name => !NORMALIZE_BASELINE.includes(name))).toEqual([]);
    for (const file of ['meeting-minutes/normalize.js', 'meeting-minutes/create-form.js', 'meeting-minutes/detail-view.js', 'workspace-kit.js', 'meeting-minutes.js', 'meeting-minutes-page.js']) writeFileSync(join(dir, file), ui(file));
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    // reading-layout.js is deliberately absent: the host answers 404 for it.
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      const minutes = await import('./meeting-minutes.js');
      assert.equal(typeof minutes.createMeetingMinutesUI, 'function');
      await assert.rejects(import('./meeting-minutes/reading-layout.js'));
    `], { cwd: dir, encoding: 'utf8', timeout: 15_000 });
    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 20_000);
