import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { validateFoundationDefinition } from '../../src/ontology-foundation.ts';

import {
  createObjectiveEditorController,
  normalizeObjectiveCollection,
  normalizeObjectiveRecord,
  normalizeReferenceCollection,
  normalizeStoryObjectiveLinks,
  objectiveJudgmentState,
} from '../../ui/objective-editor.js';

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
  }

  append(...children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      child.parentNode = this;
      this.children.push(child);
    }
  }

  appendChild(child) { this.append(child); return child; }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'value') this.value = String(value);
    if (name === 'checked') this.checked = true;
    if (name === 'disabled') this.disabled = true;
  }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
  dispatch(name, event = {}) { this.listeners.get(name)?.({ preventDefault() {}, target: this, ...event }); }
  get firstChild() { return this.children[0] ?? null; }
}

class FakeDocument { createElement(tagName) { return new FakeElement(tagName); } }

function collectText(node) {
  return `${node?.textContent ?? ''}${(node?.children ?? []).map(collectText).join('')}`;
}

function findAll(node, predicate, result = []) {
  if (!node) return result;
  if (predicate(node)) result.push(node);
  for (const child of node.children ?? []) findAll(child, predicate, result);
  return result;
}

function nodeName(node) {
  return node?.attributes?.name;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

function findButtons(node, result = []) {
  if (!node) return result;
  if (node.tagName === 'BUTTON') result.push(node);
  for (const child of node.children ?? []) findButtons(child, result);
  return result;
}

function objectiveRecord(overrides = {}) {
  return {
    definition: {
      id: 'objective-load',
      type: 'objective',
      revision: '1',
      meaning: 'フロント総対応負荷を減らす',
      desiredState: '引き継ぎと修正を含めた総負荷が減る',
      beneficiaryIds: ['org-1'],
      criteria: [{ variableRef: { id: 'variable-load', type: 'variable', revision: '1' }, operator: 'at_most', target: 120 }],
      evaluationPeriod: { from: '2026-01-01T00:00:00.000Z', until: '2026-03-31T23:59:59.000Z' },
      adoptionState: 'approved',
      authorizedUses: ['draft', 'judgment'],
      acl: { ownerId: 'owner-1', visibility: 'private', readerIds: [], writerIds: ['owner-1'] },
      storage: 'ontology',
      provenance: [],
      scope: { subjectIds: ['org-1'], validFrom: '2026-01-01T00:00:00.000Z' },
    },
    digest: `sha256:${'1'.repeat(64)}`,
    ...overrides,
  };
}

const previousDocument = globalThis.document;
afterEach(() => {
  if (previousDocument === undefined) delete globalThis.document;
  else globalThis.document = previousDocument;
});

describe('Objective editor common UI contract', () => {
  it('shows plain wording to the owner instead of internal type, store, or API names', async () => {
    const { readFile } = await import('node:fs/promises');
    const source = await readFile(new URL('../../ui/objective-editor.js', import.meta.url), 'utf8');
    // Visible copy: element text, messages, labels, and field captions.
    const visible = [...source.matchAll(/(?:text|message|'aria-label'|placeholder):\s*'([^']*)'|field\('([^']*)'/g)]
      .map((match) => match[1] ?? match[2]);
    expect(visible.length).toBeGreaterThan(20);
    for (const copy of visible) {
      expect(copy).not.toMatch(/Objective|Variable|Constraint|readiness|readback|FoundationRevisionStore|COMPANY OS|\bport\b|\bAPI\b|typed relation|Story/);
    }
  });

  it('carries canonical readback status, checked_at and source into the detail view', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const record = objectiveRecord();
    const readback = {
      contract_version: 'brainbase.objective-readback.v1',
      status: 'ready',
      checked_at: '2026-10-12T01:02:03.000Z',
      source: {
        source_type: 'foundation_revision_store',
        source_id: record.definition.id,
        source_version: record.definition.revision,
        digest: record.digest,
        provenance: record.definition.provenance,
      },
      record,
      objective: record,
      reason: null,
    };
    const normalized = normalizeObjectiveRecord(readback);
    expect(normalized).toMatchObject({
      id: record.definition.id,
      readback_status: 'ready',
      checked_at: '2026-10-12T01:02:03.000Z',
      source: { source_id: record.definition.id, source_version: record.definition.revision },
    });

    const controller = createObjectiveEditorController({
      root,
      port: { readObjective: async () => readback },
      context: {},
      canEdit: false,
      autoLoad: false,
    });
    await controller.selectObjective({ id: record.definition.id, type: 'objective', revision: record.definition.revision });
    expect(collectText(root)).toContain('確認済み');
    expect(collectText(root)).toContain('2026-10-12T01:02:03.000Z');
    expect(collectText(root)).toContain(record.definition.id);
  });

  it('shows checked_at and an explicit unconfirmed source when canonical readback is unknown', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const readback = {
      contract_version: 'brainbase.objective-readback.v1',
      status: 'unknown',
      checked_at: '2026-10-12T01:02:04.000Z',
      source: null,
      record: null,
      objective: null,
      reason: { code: 'not_found', message: '正本の目的を確認できません。' },
    };
    const controller = createObjectiveEditorController({
      root,
      port: { readObjective: async () => readback },
      context: {},
      canEdit: false,
      autoLoad: false,
    });
    await controller.selectObjective({ id: 'objective-missing', type: 'objective', revision: '1' });
    const visible = collectText(root);
    expect(visible).toContain('確認できません');
    expect(visible).toContain('正本の確認日時: 2026-10-12T01:02:04.000Z');
    expect(visible).toContain('出典: 出典を確認できません。');
  });

  it('rejects a malformed canonical readback envelope instead of rendering a record', () => {
    const record = objectiveRecord();
    expect(normalizeObjectiveRecord({
      contract_version: 'brainbase.objective-readback.v1',
      status: 'ready',
      checked_at: 'not-a-timestamp',
      source: null,
      record,
      objective: record,
      reason: null,
    })).toBeNull();
  });

  it('does not select a ready readback whose identity differs from the requested Objective', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const record = objectiveRecord({
      definition: { ...objectiveRecord().definition, id: 'objective-other' },
    });
    const readback = {
      contract_version: 'brainbase.objective-readback.v1',
      status: 'ready',
      checked_at: '2026-10-12T01:02:03.000Z',
      source: {
        source_type: 'foundation_revision_store',
        source_id: record.definition.id,
        source_version: record.definition.revision,
        digest: record.digest,
        provenance: record.definition.provenance,
      },
      record,
      objective: record,
      reason: null,
    };
    const controller = createObjectiveEditorController({
      root,
      port: { readObjective: async () => readback },
      context: {},
      canEdit: false,
      autoLoad: false,
    });

    expect(await controller.selectObjective({ id: 'objective-requested', type: 'objective', revision: '1' })).toBeNull();
    expect(controller.state.editor.state).toBe('missing');
  });

  it('keeps unknown, draft, and judgment-ready states distinct', () => {
    expect(normalizeObjectiveCollection({ records: [] })).toMatchObject({ state: 'unknown', records: null, absence_confirmed: false });
    expect(normalizeObjectiveCollection({ records: [], state: 'empty', absence_confirmed: true })).toMatchObject({ state: 'empty', records: [], absence_confirmed: true });
    expect(normalizeObjectiveCollection({ status: 'unknown' })).toMatchObject({ state: 'unknown', absence_confirmed: false });
    const draft = normalizeObjectiveRecord(objectiveRecord({ definition: { ...objectiveRecord().definition, adoptionState: 'draft' } }));
    expect(objectiveJudgmentState(draft)).toBe('draft');
    const ready = normalizeObjectiveRecord({ ...objectiveRecord(), readiness: { ready: true, issues: [] } });
    expect(objectiveJudgmentState(ready)).toBe('judgment_available');
  });

  it('does not turn malformed collection items into a confirmed empty or partial result', () => {
    const objectives = normalizeObjectiveCollection({ records: [objectiveRecord(), { id: 'broken-objective', type: 'objective' }] });
    expect(objectives).toMatchObject({ state: 'unknown', records: null, absence_confirmed: false });

    const wrongType = normalizeObjectiveCollection({ records: [{ id: 'model-1', type: 'model', revision: '1' }] });
    expect(wrongType).toMatchObject({ state: 'unknown', records: null, absence_confirmed: false });

    const refs = normalizeReferenceCollection({ refs: [{ id: 'constraint-1', type: 'constraint', revision: '1' }, { id: 'broken-ref' }] });
    expect(refs).toMatchObject({ state: 'unknown', refs: null, absence_confirmed: false });
  });

  it('requires explicit absence confirmation for empty constraints and Story links', () => {
    expect(normalizeReferenceCollection({ refs: [], state: 'empty', absence_confirmed: false }))
      .toMatchObject({ state: 'unknown', refs: null, absence_confirmed: false });
    expect(normalizeReferenceCollection({ refs: [], state: 'empty', absence_confirmed: true }))
      .toMatchObject({ state: 'empty', refs: [], absence_confirmed: true });

    expect(normalizeStoryObjectiveLinks({ links: [], state: 'empty', absence_confirmed: false }))
      .toMatchObject({ state: 'unknown', links: null, absence_confirmed: false });
    expect(normalizeStoryObjectiveLinks({ links: [], state: 'empty', absence_confirmed: true }))
      .toMatchObject({ state: 'empty', links: [], absence_confirmed: true });
  });

  it('preserves explicit collection failures instead of treating them as unknown or empty', () => {
    expect(normalizeObjectiveCollection({ records: [], state: 'permission_denied' }))
      .toMatchObject({ state: 'permission_denied', records: null, absence_confirmed: false });
    expect(normalizeReferenceCollection({ refs: [], state: 'api_unavailable' }))
      .toMatchObject({ state: 'api_unavailable', refs: null, absence_confirmed: false });
    expect(normalizeStoryObjectiveLinks({ links: [], state: 'conflict' }))
      .toMatchObject({ state: 'conflict', links: null, absence_confirmed: false });
    expect(normalizeObjectiveCollection({ records: [], state: 'missing' }))
      .toMatchObject({ state: 'missing', records: null, absence_confirmed: false });
  });

  it('rejects an Objective when any criterion has a non-Variable reference', () => {
    const invalid = objectiveRecord({
      definition: {
        ...objectiveRecord().definition,
        criteria: [{ variableRef: { id: 'model-1', type: 'model', revision: '1' }, operator: 'at_most', target: 1 }],
      },
    });
    expect(normalizeObjectiveRecord(invalid)).toBeNull();
    expect(normalizeObjectiveCollection({ records: [invalid] }))
      .toMatchObject({ state: 'unknown', records: null, absence_confirmed: false });
  });

  it('renders Story relation labels without copying Story content', () => {
    const links = normalizeStoryObjectiveLinks({ links: [{ relation: 'contributes_to', objective: { id: 'objective-1', type: 'objective', revision: '2' }, story: { id: 'story-1', type: 'story', revision: '1' } }] });
    expect(links.links[0]).toMatchObject({ relation: 'contributes_to', relationLabel: '目的への貢献' });
    expect(links.links[0].objective).toMatchObject({ id: 'objective-1', revision: '2' });
    expect(links.links[0].raw).not.toHaveProperty('content');
  });

  it('rejects a Story relation whose target is a model instead of an Objective', () => {
    const links = normalizeStoryObjectiveLinks({ links: [{ relation: 'contributes_to', objective: { id: 'model-1', type: 'model', revision: '1' }, story: { id: 'story-1', type: 'story', revision: '1' } }] });
    expect(links).toMatchObject({ state: 'unknown', links: null, absence_confirmed: false });

    const missingType = normalizeStoryObjectiveLinks({ links: [{ relation: 'contributes_to', objective: { id: 'objective-1', revision: '1' }, story: { id: 'story-1', type: 'story', revision: '1' } }] });
    expect(missingType).toMatchObject({ state: 'unknown', links: null, absence_confirmed: false });
  });

  it('requires the same ID and a readback of the new revision before verified', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const stored = new Map();
    const port = {
      listObjectives: async () => ({ records: [...stored.values()] }),
      readObjective: async (id, _context, revision) => {
        const record = stored.get(id);
        return record && (!revision || record.definition.revision === revision) ? record : null;
      },
      checkObjectiveReadiness: async () => ({ ready: false, issues: [{ code: 'MISSING_VARIABLE_REVISION', path: 'criteria[0]', message: 'Variable is missing' }] }),
      createObjective: async (definition) => {
        const record = { definition: { ...definition, revision: '1' }, digest: 'sha256:created' };
        stored.set(definition.id, record);
        return { id: definition.id, type: 'objective', revision: '1', digest: record.digest };
      },
    };
    const controller = createObjectiveEditorController({ root, port, context: { principal: 'owner-1' }, canEdit: true, autoLoad: false });
    controller.beginCreate();
    const result = await controller.saveObjective({
      id: 'objective-created', type: 'objective', revision: '1', meaning: '目的', desiredState: '状態', beneficiaryIds: [], criteria: [],
      evaluationPeriod: { from: '2026-01-01T00:00:00.000Z', until: '2026-03-31T00:00:00.000Z' }, adoptionState: 'draft', authorizedUses: ['draft'],
      acl: { ownerId: 'owner-1', visibility: 'private', readerIds: [], writerIds: ['owner-1'] }, storage: 'ontology', provenance: [], scope: { subjectIds: ['org-1'], validFrom: '2026-01-01T00:00:00.000Z' },
    });
    expect(result.state).toBe('verified');
    expect(result.readback.definition.id).toBe('objective-created');
    expect(collectText(root)).toContain('正本と一致');
  });

  it('keeps draft input and reports revision conflicts without retrying', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    let updates = 0;
    const port = {
      listObjectives: async () => ({ records: [objectiveRecord()] }),
      readObjective: async () => objectiveRecord(),
      checkObjectiveReadiness: async () => ({ ready: true, issues: [] }),
      updateObjective: async () => { updates += 1; const error = new Error('stale'); error.code = 'revision_conflict'; error.currentRevision = '2'; throw error; },
    };
    const controller = createObjectiveEditorController({ root, port, context: { principal: 'owner-1' }, canEdit: true, autoLoad: false });
    await controller.selectObjective({ id: 'objective-load', type: 'objective', revision: '1' });
    const draft = { ...controller.state.editor.draft, meaning: '入力を保持する' };
    const result = await controller.saveObjective(draft);
    expect(result.state).toBe('conflict');
    expect(result.currentRevision).toBe('2');
    expect(updates).toBe(1);
    expect(controller.state.editor.draft.meaning).toBe('入力を保持する');
  });

  it('keeps an update unverified when the mutation returns the expected revision again', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    let updates = 0;
    const port = {
      readObjective: async () => objectiveRecord(),
      checkObjectiveReadiness: async () => ({ ready: true, issues: [] }),
      updateObjective: async (id, expectedRevision) => {
        updates += 1;
        return { id, type: 'objective', revision: expectedRevision, digest: 'sha256:objective-1' };
      },
    };
    const controller = createObjectiveEditorController({ root, port, context: { principal: 'owner-1' }, canEdit: true, autoLoad: false });
    await controller.selectObjective({ id: 'objective-load', type: 'objective', revision: '1' });
    const result = await controller.saveObjective({ ...controller.state.editor.draft, meaning: '新版を返さない更新' });
    expect(result.state).toBe('saved_unverified');
    expect(result.expectedRevision).toBe('1');
    expect(result.reference.revision).toBe('1');
    expect(updates).toBe(1);
  });

  it('shows constraints read-only and hides the Story tab only when the host asks', async () => {
    globalThis.document = new FakeDocument();
    const buttons = (node) => findButtons(node).map((button) => button.textContent);
    const port = {
      readObjective: async () => objectiveRecord(),
      checkObjectiveReadiness: async () => ({ ready: true, issues: [] }),
      listObjectiveConstraintRefs: async () => ({ refs: [{ id: 'constraint-1', type: 'constraint', revision: '1', meaning: '夜は働かない' }], absence_confirmed: true }),
    };

    const defaultRoot = new FakeElement('div');
    const defaults = createObjectiveEditorController({ root: defaultRoot, port, context: {}, canEdit: true, autoLoad: false });
    await defaults.selectObjective({ id: 'objective-load', type: 'objective', revision: '1' });
    expect(buttons(defaultRoot)).toEqual(expect.arrayContaining(['Story参照', '外す', '参照を追加']));

    const root = new FakeElement('div');
    const readOnly = createObjectiveEditorController({ root, port, context: {}, canEdit: true, autoLoad: false, constraintsEditable: false, storyLinks: false });
    await readOnly.selectObjective({ id: 'objective-load', type: 'objective', revision: '1' });
    expect(collectText(root)).toContain('constraint-1@1');
    expect(collectText(root)).toContain('制約の参照はここでは表示だけです。');
    expect(buttons(root)).not.toContain('外す');
    expect(buttons(root)).not.toContain('参照を追加');
    expect(buttons(root)).not.toContain('Story参照');
    readOnly.addConstraintRef({ id: 'constraint-2', type: 'constraint', revision: '1' });
    readOnly.removeConstraintRef({ id: 'constraint-1', type: 'constraint', revision: '1' });
    expect(readOnly.state.editor.constraintRefs.map((ref) => ref.id)).toEqual(['constraint-1']);
    expect(readOnly.state.editor.constraintRefsChanged).toBe(false);
  });

  it('lists each Objective with its desired state, evaluation period, accountable person and criteria', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    // Noon UTC keeps the local calendar date stable in every common time zone.
    const record = objectiveRecord({ definition: {
      ...objectiveRecord().definition,
      accountableId: 'self',
      evaluationPeriod: { from: '2026-01-15T12:00:00.000Z', until: '2026-03-15T12:00:00.000Z' },
    } });
    const controller = createObjectiveEditorController({
      root, port: { listObjectives: async () => ({ records: [record], absence_confirmed: true }) }, context: {}, autoLoad: false,
    });
    await controller.loadObjectives();
    const text = collectText(root);
    expect(text).toContain('実現したい状態: 引き継ぎと修正を含めた総負荷が減る');
    expect(text).toContain('評価期間 2026-01-15〜2026-03-15');
    expect(text).toContain('責任者 self');
    expect(text).toContain('評価基準 1件');
    expect(text).toContain('承認済み');
  });

  it('renders choices as selects, names known readiness in the list and re-reads it for a saved revision', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const readinessCalls = [];
    let current = objectiveRecord();
    const port = {
      listObjectives: async () => ({ records: [{ ...current, readiness: { ready: false, issues: [{ code: 'MISSING_FIELD', path: 'criteria', message: 'x' }] } }], absence_confirmed: true }),
      readObjective: async (_id, _context, revision) => (!revision || revision === current.definition.revision ? current : null),
      checkObjectiveReadiness: async (_id, _context, revision) => { readinessCalls.push(revision); return { ready: revision === '2', issues: [] }; },
      updateObjective: async (id, expectedRevision, definition) => {
        current = { definition: { ...definition, revision: '2' }, digest: 'sha256:objective-2' };
        return { id, type: 'objective', revision: '2', digest: 'sha256:objective-2' };
      },
    };
    const controller = createObjectiveEditorController({ root, port, context: {}, canEdit: true, autoLoad: false });
    await controller.selectObjective({ id: 'objective-load', type: 'objective', revision: '1' });
    expect(collectText(root)).toContain('判断に使えない');
    const adoption = findAll(root, (node) => nodeName(node) === 'adoption_state')[0];
    expect(adoption.tagName).toBe('SELECT');
    expect(findAll(root, (node) => nodeName(node) === 'criteria.0.operator')[0].tagName).toBe('SELECT');

    const result = await controller.saveObjective({ ...controller.state.editor.draft, meaning: '新しい版' });
    expect(result.state).toBe('verified');
    expect(readinessCalls).toEqual(['1', '2']);
    expect(controller.state.readiness).toMatchObject({ state: 'ready', ready: true });
    expect(collectText(root)).toContain('判断に利用可能');

    controller.state.view = 'list';
    await controller.loadObjectives();
    expect(collectText(root)).toContain('判断に使えない（不足1件）');
  });

  it('shows the host readiness message and next action when judgment is unavailable', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const port = {
      readObjective: async () => objectiveRecord(),
      checkObjectiveReadiness: async () => ({
        ready: false,
        issues: [],
        message: '評価に必要な変数の版を確認できません。',
        next_action: '変数を読み直してから再確認してください。',
      }),
    };
    const controller = createObjectiveEditorController({ root, port, context: {}, canEdit: true, autoLoad: false });

    await controller.selectObjective({ id: 'objective-load', type: 'objective', revision: '1' });

    expect(controller.state.readiness).toMatchObject({
      state: 'ready',
      ready: false,
      message: '評価に必要な変数の版を確認できません。',
      next_action: '変数を読み直してから再確認してください。',
    });
    expect(collectText(root)).toContain('評価に必要な変数の版を確認できません。');
    expect(collectText(root)).toContain('次の対応: 変数を読み直してから再確認してください。');
  });

  describe('draft submissions and interrupted requests', () => {
    function mount(port, options = {}) {
      globalThis.document = new FakeDocument();
      const root = new FakeElement('div');
      const rail = new FakeElement('aside');
      const controller = createObjectiveEditorController({
        root, rail, port, canEdit: true, autoLoad: false, constraintsEditable: false, ...options,
      });
      return { root, rail, controller };
    }

    function record(id, revision = '1') {
      return objectiveRecord({
        definition: { ...objectiveRecord().definition, id, revision },
        digest: `sha256:${id}-${revision}`,
      });
    }

    it('omits an unspecified evaluation period and sends a canonical-valid draft', async () => {
      let submitted;
      const { controller } = mount({ createObjective: async (definition) => {
        submitted = definition;
        return { id: definition.id, type: 'objective', revision: '1' };
      } });
      controller.beginCreate();
      const draft = { ...objectiveRecord().definition, evaluationPeriod: { from: '', until: '' }, adoptionState: 'draft', authorizedUses: ['draft'] };
      await controller.saveObjective(draft);
      expect(submitted).not.toHaveProperty('evaluationPeriod');
      expect(validateFoundationDefinition(submitted, { use: 'draft' })).toMatchObject({ valid: true });
      expect(validateFoundationDefinition(submitted, { use: 'judgment' }).valid).toBe(false);
      expect(draft.evaluationPeriod).toEqual({ from: '', until: '' });
    });

    it.each([
      ['', '', undefined],
      ['2026-10-01T09:00', '', { from: new Date('2026-10-01T09:00').toISOString(), until: '' }],
      ['', '2026-10-07T18:00', { from: '', until: new Date('2026-10-07T18:00').toISOString() }],
      ['2026-10-01T09:00', '2026-10-07T18:00', { from: new Date('2026-10-01T09:00').toISOString(), until: new Date('2026-10-07T18:00').toISOString() }],
    ])('serializes form dates %s / %s without inventing missing boundaries', async (from, until, expected) => {
      let submitted;
      const { controller, rail } = mount({ createObjective: async (definition) => {
        submitted = definition;
        return { id: definition.id, type: 'objective', revision: '1' };
      } });
      controller.beginCreate();
      const form = findAll(rail, (node) => node.className === 'objective-editor-form')[0];
      for (const [name, value] of Object.entries({ id: 'objective-new', meaning: '新しい目的', desired_state: '望む状態', evaluation_from: from, evaluation_until: until })) {
        findAll(form, (node) => nodeName(node) === name)[0].value = value;
      }
      form.dispatch('submit');
      await nextTick();
      expect(submitted.evaluationPeriod).toEqual(expected);
      if (expected === undefined) expect(Object.hasOwn(submitted, 'evaluationPeriod')).toBe(false);
    });

    it('preserves malformed periods so canonical validation can reject them', async () => {
      let submitted;
      const { controller } = mount({ createObjective: async (definition) => {
        submitted = definition;
        return { id: definition.id, type: 'objective', revision: '1' };
      } });
      controller.beginCreate();
      await controller.saveObjective({ ...objectiveRecord().definition, evaluationPeriod: { from: [], until: '' } });
      expect(submitted.evaluationPeriod).toEqual({ from: [], until: '' });
      expect(validateFoundationDefinition(submitted, { use: 'draft' }).issues).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'evaluationPeriod' }),
      ]));
    });

    it('keeps typed fields when adding criteria, rendering again or clicking New twice', () => {
      const { controller, rail } = mount({});
      controller.beginCreate();
      let form = findAll(rail, (node) => node.className === 'objective-editor-form')[0];
      findAll(form, (node) => nodeName(node) === 'meaning')[0].value = '途中の入力を残す';
      findButtons(form).find((button) => button.textContent === '基準を追加').dispatch('click');
      expect(controller.state.editor.draft.meaning).toBe('途中の入力を残す');
      expect(controller.state.editor.draft.criteria).toHaveLength(1);
      form = findAll(rail, (node) => node.className === 'objective-editor-form')[0];
      findAll(form, (node) => nodeName(node) === 'desired_state')[0].value = '入力した状態';
      form.dispatch('input');
      controller.beginCreate();
      controller.render();
      expect(controller.state.editor.draft.desiredState).toBe('入力した状態');
      expect(controller.state.editor.draft.criteria).toHaveLength(1);
      expect(findAll(rail, (node) => nodeName(node) === 'meaning')[0].value).toBe('途中の入力を残す');
    });

    it('allows only one write while pending, snapshots the draft, and does not reopen after Cancel', async () => {
      const write = deferred();
      const submitted = [];
      const { controller, rail } = mount({ createObjective: async (definition) => {
        submitted.push(definition);
        return write.promise;
      } });
      controller.beginCreate();
      const draft = { ...controller.state.editor.draft, id: 'objective-new', meaning: '送信時の入力' };
      const first = controller.saveObjective(draft);
      expect((await controller.saveObjective(draft)).state).toBe('saving');
      const form = findAll(rail, (node) => node.className === 'objective-editor-form')[0];
      expect(findAll(form, (node) => nodeName(node) === 'meaning')[0].disabled).toBe(true);
      expect(findButtons(form).find((button) => button.textContent === 'キャンセル').disabled).toBe(false);
      draft.meaning = '送信後の変更';
      controller.cancelEdit();
      controller.beginCreate();
      controller.state.editor.draft.meaning = '次の目的';
      expect((await controller.saveObjective({ ...draft, id: 'objective-next' })).state).toBe('saving');
      write.resolve({ id: 'objective-new', type: 'objective', revision: '1' });
      expect((await first).state).toBe('saved_unverified');
      expect(submitted).toHaveLength(1);
      expect(submitted[0].meaning).toBe('送信時の入力');
      expect(controller.state.editor.mode).toBe('create');
      expect(controller.state.editor.draft.meaning).toBe('次の目的');
      expect(controller.state.save.state).toBe('idle');
      expect(controller.state.selected).toBeNull();
      expect(findButtons(rail).find((button) => button.textContent === '保存').disabled).toBe(false);
    });

    it('keeps a newer selection when an older read finishes or fails later', async () => {
      const older = deferred();
      const { controller } = mount({ readObjective: async (id) => id === 'older' ? older.promise : record(id) });
      const first = controller.selectObjective({ id: 'older', revision: '1' });
      await controller.selectObjective({ id: 'newer', revision: '1' });
      older.resolve(record('older'));
      await first;
      expect(controller.state.selected.id).toBe('newer');
      expect(controller.state.editor.draft.id).toBe('newer');

      const failed = deferred();
      const other = mount({ readObjective: async (id) => id === 'older' ? failed.promise : record(id) }).controller;
      const pending = other.selectObjective({ id: 'older', revision: '1' });
      await other.selectObjective({ id: 'newer', revision: '1' });
      failed.reject(new Error('late failure'));
      await pending;
      expect(other.state.selected.id).toBe('newer');
      expect(other.state.editor.state).toBe('ready');
    });

    it('does not replace a new draft with an earlier Objective read', async () => {
      const read = deferred();
      const { controller } = mount({ readObjective: () => read.promise });
      const pending = controller.selectObjective({ id: 'older', revision: '1' });
      controller.beginCreate();
      controller.state.editor.draft.meaning = '入力中';
      read.resolve(record('older'));
      await pending;
      expect(controller.state.selected).toBeNull();
      expect(controller.state.editor.mode).toBe('create');
      expect(controller.state.editor.draft.meaning).toBe('入力中');
    });

    it('ignores old readiness and constraints after selecting another Objective', async () => {
      const readiness = deferred();
      const constraints = deferred();
      const { controller } = mount({
        readObjective: async (id) => record(id),
        checkObjectiveReadiness: (id) => id === 'older' ? readiness.promise : Promise.resolve({ ready: false, issues: [] }),
        listObjectiveConstraintRefs: ({ id }) => id === 'older' ? constraints.promise : Promise.resolve({ refs: [], absence_confirmed: true }),
      });
      const first = controller.selectObjective({ id: 'older', revision: '1' });
      await nextTick();
      await controller.selectObjective({ id: 'newer', revision: '1' });
      readiness.resolve({ ready: true, issues: [] });
      constraints.resolve({ refs: [{ id: 'old-constraint', type: 'constraint', revision: '1' }], absence_confirmed: true });
      await first;
      expect(controller.state.selected.id).toBe('newer');
      expect(controller.state.readiness.ready).toBe(false);
      expect(controller.state.selected.readiness.ready).toBe(false);
      expect(controller.state.editor.constraintRefs).toEqual([]);
    });

    it('does not replace a newer list with an earlier response', async () => {
      const first = deferred();
      let calls = 0;
      const { controller } = mount({
        listObjectives: () => ++calls === 1 ? first.promise : Promise.resolve({ records: [record('newer')], absence_confirmed: true }),
        readObjective: async (id) => record(id),
      });
      const pending = controller.loadObjectives();
      await controller.loadObjectives();
      first.resolve({ records: [record('older')], absence_confirmed: true });
      await pending;
      expect(controller.state.objectives.records.map((item) => item.id)).toEqual(['newer']);
      expect(controller.state.selected.id).toBe('newer');
    });

    it('does not overwrite a newer selection with an old save readback', async () => {
      const readback = deferred();
      const updates = [];
      const { controller } = mount({
        readObjective: async (id, _context, revision) => revision === '2' ? readback.promise : record(id),
        updateObjective: async (id, revision) => { updates.push([id, revision]); return { id, type: 'objective', revision: '2' }; },
      });
      await controller.selectObjective({ id: 'older', revision: '1' });
      controller.beginEdit();
      const pending = controller.saveObjective({ ...controller.state.editor.draft, meaning: '更新' });
      await nextTick();
      await controller.selectObjective({ id: 'newer', revision: '1' });
      readback.resolve(record('older', '2'));
      await pending;
      expect(updates).toEqual([['older', '1']]);
      expect(controller.state.selected.id).toBe('newer');
      expect(controller.state.editor.expectedRevision).toBe('1');
      expect(controller.state.save.state).toBe('idle');
    });

    it('does not repeat a committed write after readback fails', async () => {
      let writes = 0;
      const { controller, rail } = mount({
        createObjective: async (definition) => { writes += 1; return { id: definition.id, type: 'objective', revision: '1' }; },
        readObjective: async () => { throw new Error('readback unavailable'); },
      });
      controller.beginCreate();
      const draft = { ...controller.state.editor.draft, id: 'objective-new' };
      expect((await controller.saveObjective(draft)).state).toBe('saved_unverified');
      expect((await controller.saveObjective(draft)).state).toBe('saved_unverified');
      expect(writes).toBe(1);
      expect(findButtons(rail).some((button) => button.textContent === 'もう一度保存')).toBe(false);
      expect(findButtons(rail).find((button) => button.textContent === '保存').disabled).toBe(true);
    });

    it('ignores a detached submit form after cancelling and reopening', async () => {
      let writes = 0;
      const { controller, rail } = mount({ createObjective: async () => { writes += 1; } });
      controller.beginCreate();
      const oldForm = findAll(rail, (node) => node.className === 'objective-editor-form')[0];
      controller.cancelEdit();
      controller.beginCreate();
      controller.state.editor.draft.meaning = '新しい入力';
      oldForm.dispatch('submit');
      await nextTick();
      expect(writes).toBe(0);
      expect(controller.state.editor.draft.meaning).toBe('新しい入力');
    });

    it('does not write through a read-only controller', async () => {
      let writes = 0;
      const { controller } = mount({ createObjective: async () => { writes += 1; } }, { canEdit: false });
      controller.beginCreate();
      expect((await controller.saveObjective({ id: 'objective-new' })).state).toBe('permission_denied');
      expect(writes).toBe(0);
    });

    it('turns an initially editable editor read-only after a canonical 403', async () => {
      globalThis.document = new FakeDocument();
      const root = new FakeElement('div');
      const denied = Object.assign(new Error('foundation_permission_denied'), { status: 403 });
      const controller = createObjectiveEditorController({
        root,
        port: { listObjectives: async () => { throw denied; } },
        canEdit: true,
        autoLoad: false,
      });

      await controller.loadObjectives();

      expect(controller.state.permissionDenied).toBe(true);
      expect(collectText(root)).toContain('権限不足');
      expect(findButtons(root).map((button) => button.textContent)).not.toContain('新しい目的');
      expect((await controller.saveObjective({ id: 'objective-new' })).state).toBe('permission_denied');
    });
  });

  describe('workspace layout (the host gives a rail)', () => {
    const byClass = (node, className) => findAll(node, (element) => String(element?.className ?? '').split(' ').includes(className));
    const rowsOf = (ledger) => byClass(ledger, 'bb-ws-ledger-row').filter((row) => !row.className.includes('bb-ws-ledger-head'));
    const second = () => objectiveRecord({
      definition: { ...objectiveRecord().definition, id: 'objective-sleep', meaning: '睡眠を守る', desiredState: '23時に寝る', adoptionState: 'draft', criteria: [] },
      digest: 'sha256:sleep',
    });

    function workspacePort(overrides = {}) {
      const stored = new Map([['objective-load', objectiveRecord()], ['objective-sleep', second()]]);
      const calls = [];
      const port = {
        listObjectives: async () => ({
          records: [
            { ...stored.get('objective-load'), readiness: { ready: true, issues: [] } },
            { ...stored.get('objective-sleep'), readiness: { ready: false, issues: [{ code: 'MISSING', path: 'criteria', message: '評価基準がありません' }] } },
          ],
          absence_confirmed: true,
        }),
        readObjective: async (id, _context, revision) => {
          calls.push(['read', id, revision]);
          const record = stored.get(id);
          return record && (!revision || record.definition.revision === revision) ? record : null;
        },
        checkObjectiveReadiness: async (id) => (id === 'objective-load' ? { ready: true, issues: [] } : { ready: false, issues: [{ code: 'MISSING', path: 'criteria', message: '評価基準がありません' }] }),
        listObjectiveConstraintRefs: async () => ({ refs: [{ id: 'constraint-night', type: 'constraint', revision: '1', meaning: '夜は働かない' }], absence_confirmed: true }),
        updateObjective: async (id, expectedRevision, definition) => {
          calls.push(['update', id, expectedRevision]);
          const next = String(Number(expectedRevision) + 1);
          stored.set(id, { definition: { ...definition, revision: next }, digest: `sha256:${next}` });
          return { id, type: 'objective', revision: next, digest: `sha256:${next}` };
        },
        createObjective: async (definition) => {
          stored.set(definition.id, { definition: { ...definition, revision: '1' }, digest: 'sha256:new' });
          return { id: definition.id, type: 'objective', revision: '1', digest: 'sha256:new' };
        },
        ...overrides,
      };
      return { port, calls, stored };
    }

    async function mountWorkspace(options = {}) {
      globalThis.document = new FakeDocument();
      const root = new FakeElement('div');
      const rail = new FakeElement('aside');
      const { port, calls, stored } = workspacePort(options.port);
      const controllerOptions = {
        root, rail, page: { crumbs: ['あなたのBrainbase', '目的と現状'], source: '手元のGraph' },
        port, context: {}, canEdit: options.canEdit ?? true, constraintsEditable: false, storyLinks: false, autoLoad: false,
        ...options.host,
      };
      const controller = createObjectiveEditorController(controllerOptions);
      await controller.loadObjectives();
      return { root, rail, controller, calls, stored, controllerOptions };
    }

    it('builds the page head, metrics and the objectives ledger, and opens with the first objective in the rail', async () => {
      const { root, rail, controller } = await mountWorkspace();
      expect(collectText(byClass(root, 'bb-ws-breadcrumb')[0])).toBe('あなたのBrainbase/目的と現状');
      expect(findAll(root, (node) => node.tagName === 'H1')[0].textContent).toBe('目的と現状');
      expect(byClass(root, 'bb-ws-source')[0].textContent).toBe('手元のGraph');
      expect(findButtons(byClass(root, 'bb-ws-page-head')[0]).filter((button) => button.className !== 'bb-ws-help-button').map((button) => [button.textContent, button.className]))
        .toEqual([['再読込', 'bb-ws-button'], ['新しい目的', 'bb-ws-button is-primary']]);
      // No tabs in this layout.
      expect(byClass(root, 'objective-editor-tab')).toHaveLength(0);
      const metrics = byClass(root, 'bb-ws-metric').map((metric) => [metric.children[0].textContent, metric.children[1].textContent]);
      expect(metrics).toEqual([['目的', '2'], ['判断に使える', '1'], ['下書き', '1']]);

      const ledger = byClass(root, 'bb-objective-ledger')[0];
      expect(byClass(ledger, 'bb-ws-ledger-head')[0].children.map((cell) => cell.textContent)).toEqual(['目的', '望ましい状態', '状態', '判断に使えるか', '評価期間']);
      const rows = rowsOf(ledger);
      expect(rows.map((row) => row.children.map(collectText).slice(0, 4))).toEqual([
        ['フロント総対応負荷を減らすobjective-load@1', '引き継ぎと修正を含めた総負荷が減る', '承認済み', '使える'],
        ['睡眠を守るobjective-sleep@1', '23時に寝る', '下書き', '使えない・不足1件'],
      ]);
      // The ledger shortens the period; the end drops its year inside the same year.
      const localDate = (iso, withYear) => { const date = new Date(iso); return `${withYear ? `${date.getFullYear()}/` : ''}${date.getMonth() + 1}/${date.getDate()}`; };
      const sameYear = new Date('2026-01-01T00:00:00.000Z').getFullYear() === new Date('2026-03-31T23:59:59.000Z').getFullYear();
      expect(collectText(rows[0].children[4])).toBe(`${localDate('2026-01-01T00:00:00.000Z', true)}〜${localDate('2026-03-31T23:59:59.000Z', !sameYear)}`);
      expect(rows[0].className).toContain('is-selected');
      expect(controller.state.selectedId).toBe('objective-load');

      const panel = byClass(rail, 'bb-objective-rail')[0];
      expect(panel.attributes['data-rail-mode']).toBe('detail');
      expect(collectText(byClass(panel, 'bb-ws-rail-head')[0])).toBe('目的フロント総対応負荷を減らすobjective-load@1');
      const blocks = byClass(panel, 'bb-ws-rail-block').map((block) => block.attributes['aria-label']);
      expect(blocks).toEqual(['概要', '評価基準 1件', '制約の参照', '判断に使えるか']);
      const text = collectText(panel);
      expect(text).toContain('責任者未記録');
      expect(text).toContain('variable-load@1120 以下');
      expect(text).toContain('constraint-night@1夜は働かない');
      expect(text).toContain('制約の参照はここでは表示だけです。');
      expect(text).toContain('判断に利用可能');
      expect(findButtons(panel).map((button) => button.textContent)).toEqual(['目的を編集']);
      // The workspace itself holds no form.
      expect(findAll(root, (node) => node.tagName === 'FORM')).toHaveLength(0);
    });

    it('removes a stale usable label after readiness fails and exposes the retry action', async () => {
      let checks = 0;
      const failure = Object.assign(new Error('正本の確認に失敗しました'), { code: 'foundation_refresh_failed' });
      const { root, rail, controller } = await mountWorkspace({
        port: {
          checkObjectiveReadiness: async () => {
            checks += 1;
            if (checks === 1) throw failure;
            return { ready: true, issues: [] };
          },
        },
      });
      const row = rowsOf(byClass(root, 'bb-objective-ledger')[0])[0];
      expect(collectText(row)).toContain('未確認');
      expect(collectText(row)).not.toContain('使える');
      expect(controller.state.objectives.records[0].readiness).toMatchObject({ state: 'error_retryable', ready: null });

      const panel = byClass(rail, 'bb-objective-rail')[0];
      expect(collectText(panel)).toContain('取得失敗');
      const retry = findButtons(panel).find((button) => button.textContent === '再読込');
      expect(retry).toBeDefined();
      retry.dispatch('click');
      await nextTick();
      expect(checks).toBe(2);
      expect(controller.state.objectives.records[0].readiness).toMatchObject({ state: 'ready', ready: true });
      expect(collectText(rowsOf(byClass(root, 'bb-objective-ledger')[0])[0])).toContain('使える');
    });

    it('reflects a successful readiness check in the matching list record', async () => {
      const { root, controller } = await mountWorkspace({
        port: {
          listObjectives: async () => ({
            records: [
              { ...objectiveRecord(), readiness: { ready: false, issues: [{ code: 'MISSING', path: 'criteria', message: '評価基準がありません' }] } },
              { ...second(), readiness: { ready: false, issues: [{ code: 'MISSING', path: 'criteria', message: '評価基準がありません' }] } },
            ],
            absence_confirmed: true,
          }),
          checkObjectiveReadiness: async (id) => id === 'objective-load' ? { ready: true, issues: [] } : { ready: false, issues: [] },
        },
      });
      expect(controller.state.objectives.records[0].readiness).toMatchObject({ state: 'ready', ready: true });
      expect(controller.state.objectives.records[1].readiness).toMatchObject({ state: 'ready', ready: false });
      expect(collectText(rowsOf(byClass(root, 'bb-objective-ledger')[0])[0])).toContain('使える');
    });

    it('removes a usable label when no readiness check method is available', async () => {
      const { root, rail, controller } = await mountWorkspace({ port: { checkObjectiveReadiness: undefined } });
      const record = controller.state.objectives.records[0];
      expect(record.readiness).toMatchObject({ state: 'unknown', ready: null });
      const row = rowsOf(byClass(root, 'bb-objective-ledger')[0])[0];
      expect(collectText(row)).toContain('未確認');
      expect(collectText(row)).not.toContain('使える');
      expect(findButtons(byClass(rail, 'bb-objective-rail')[0]).map((button) => button.textContent)).toEqual(['目的を編集']);
    });

    it('isolates readiness by objective ID and revision when an older request finishes late', async () => {
      const olderCheck = deferred();
      const other = objectiveRecord({
        definition: { ...objectiveRecord().definition, id: 'objective-other', revision: '2' },
        readiness: { ready: false, issues: [] },
      });
      const targetOld = objectiveRecord({
        definition: { ...objectiveRecord().definition, id: 'objective-target', revision: '1' },
        readiness: { ready: false, issues: [] },
      });
      const targetCurrent = objectiveRecord({
        definition: { ...objectiveRecord().definition, id: 'objective-target', revision: '2' },
        readiness: { ready: false, issues: [] },
      });
      globalThis.document = new FakeDocument();
      const root = new FakeElement('div');
      const rail = new FakeElement('aside');
      const port = {
        listObjectives: async () => ({ records: [other, targetOld, targetCurrent], absence_confirmed: true }),
        readObjective: async (id, _context, revision) => [other, targetOld, targetCurrent].find((item) => item.definition.id === id && item.definition.revision === revision),
        checkObjectiveReadiness: async (id, _context, revision) => id === 'objective-other'
          ? olderCheck.promise
          : { ready: true, issues: [] },
        listObjectiveConstraintRefs: async () => ({ refs: [], absence_confirmed: true }),
      };
      const controller = createObjectiveEditorController({ root, rail, port, context: {}, canEdit: true, autoLoad: false, constraintsEditable: false });
      const loading = controller.loadObjectives();
      const skeleton = byClass(root, 'bb-ws-skeleton--cards')[0];
      expect(skeleton.attributes['aria-busy']).toBe('true');
      await nextTick();
      expect(byClass(root, 'bb-ws-skeleton--cards')).toHaveLength(0);
      await controller.selectObjective({ id: 'objective-target', type: 'objective', revision: '2' });
      olderCheck.resolve({ ready: true, issues: [] });
      await loading;

      const readiness = new Map(controller.state.objectives.records.map((item) => [`${item.id}@${item.revision}`, item.readiness]));
      expect(readiness.get('objective-other@2')).toMatchObject({ state: 'ready', ready: false });
      expect(readiness.get('objective-target@1')).toMatchObject({ state: 'ready', ready: false });
      expect(readiness.get('objective-target@2')).toMatchObject({ state: 'ready', ready: true });
      expect(controller.state.selected).toMatchObject({ id: 'objective-target', revision: '2' });
    });

    it('gives the rail the objective the owner selects', async () => {
      const { root, rail } = await mountWorkspace();
      rowsOf(byClass(root, 'bb-objective-ledger')[0])[1].dispatch('click');
      await new Promise((resolve) => setTimeout(resolve, 0));
      const rows = rowsOf(byClass(root, 'bb-objective-ledger')[0]);
      expect(rows[1].className).toContain('is-selected');
      expect(rows[0].className).not.toContain('is-selected');
      const panel = byClass(rail, 'bb-objective-rail')[0];
      expect(collectText(byClass(panel, 'bb-ws-rail-head')[0])).toContain('睡眠を守る');
      expect(collectText(panel)).toContain('評価基準はまだありません。');
      expect(collectText(panel)).toContain('編集して保存すると同じ目的の新しい版を作ります。保存結果を読み戻して確認し、確認できない場合はその状態を表示します。');
      expect(collectText(panel)).toContain('criteria: 評価基準がありません');
    });

    it('opens the edit form in the rail, saves a new revision and shows the read-back', async () => {
      const { rail, controller, calls } = await mountWorkspace();
      findButtons(rail).find((button) => button.textContent === '目的を編集').dispatch('click');
      let panel = byClass(rail, 'bb-objective-rail')[0];
      expect(panel.attributes['data-rail-mode']).toBe('form');
      expect(collectText(byClass(panel, 'bb-ws-rail-head')[0])).toContain('目的を編集');
      const form = findAll(panel, (node) => node.tagName === 'FORM')[0];
      expect(findButtons(form).map((button) => button.textContent)).toEqual(expect.arrayContaining(['保存', 'キャンセル']));
      findAll(form, (node) => nodeName(node) === 'meaning')[0].value = '総負荷を二割減らす';
      form.dispatch('submit');
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(calls).toContainEqual(['update', 'objective-load', '1']);
      expect(controller.state.save.state).toBe('verified');
      panel = byClass(rail, 'bb-objective-rail')[0];
      expect(panel.attributes['data-rail-mode']).toBe('detail');
      const text = collectText(panel);
      expect(text).toContain('正本と一致：保存した版（objective-load@2）を読み戻して確かめました。');
      expect(collectText(byClass(panel, 'bb-ws-rail-head')[0])).toBe('目的総負荷を二割減らすobjective-load@2');
    });

    it('keeps the draft and shows the current revision in the rail on a revision conflict', async () => {
      const { rail, controller } = await mountWorkspace({
        port: { updateObjective: async () => { const error = new Error('stale'); error.code = 'revision_conflict'; error.currentRevision = '3'; throw error; } },
      });
      controller.beginEdit();
      const result = await controller.saveObjective({ ...controller.state.editor.draft, meaning: '入力を保持する' });
      expect(result.state).toBe('conflict');
      const panel = byClass(rail, 'bb-objective-rail')[0];
      expect(panel.attributes['data-rail-mode']).toBe('form');
      const text = collectText(panel);
      expect(text).toContain('版の競合');
      expect(text).toContain('現在の版: 3。入力は残しています。');
      expect(findAll(panel, (node) => nodeName(node) === 'meaning')[0].value).toBe('入力を保持する');
      // Saving again against the same revision would fail again, so there is no retry button.
      expect(findButtons(byClass(panel, 'bb-ws-notice')[0])).toHaveLength(0);
    });

    it('creates an objective from the page head in the rail, and cancelling returns to the previous one', async () => {
      const { root, rail, controller } = await mountWorkspace();
      findButtons(byClass(root, 'bb-ws-page-head')[0]).find((button) => button.textContent === '新しい目的').dispatch('click');
      let panel = byClass(rail, 'bb-objective-rail')[0];
      expect(panel.attributes['data-rail-mode']).toBe('form');
      expect(collectText(byClass(panel, 'bb-ws-rail-head')[0])).toContain('新しい目的');
      findButtons(panel).find((button) => button.textContent === 'キャンセル').dispatch('click');
      await new Promise((resolve) => setTimeout(resolve, 0));
      panel = byClass(rail, 'bb-objective-rail')[0];
      expect(panel.attributes['data-rail-mode']).toBe('detail');
      expect(controller.state.selectedId).toBe('objective-load');
      expect(collectText(byClass(panel, 'bb-ws-rail-head')[0])).toContain('フロント総対応負荷を減らす');
    });

    it('offers no edit actions when the host does not allow writing', async () => {
      const { root, rail } = await mountWorkspace({ canEdit: false });
      expect(findButtons(byClass(root, 'bb-ws-page-head')[0]).filter((button) => button.className !== 'bb-ws-help-button').map((button) => button.textContent)).toEqual(['再読込']);
      expect(findButtons(rail)).toHaveLength(0);
    });

    it('shows a failed list as a notice with 未確認 metrics, never as zero objectives', async () => {
      const { root } = await mountWorkspace({ port: { listObjectives: async () => { const error = new Error('読めません'); error.statusCode = 503; throw error; } } });
      expect(byClass(root, 'bb-ws-metric').map((metric) => metric.children[1].textContent)).toEqual(['未確認', '未確認', '未確認']);
      expect(byClass(root, 'bb-objective-ledger')).toHaveLength(0);
      const notice = byClass(root, 'bb-ws-notice')[0];
      expect(notice.className).toContain('is-danger');
      expect(collectText(notice)).toContain('読めません');
      expect(collectText(root)).not.toContain('目的はまだ登録されていません。');
    });

    it('takes the host title, lead, notice and buttons in the page head', async () => {
      const clicks = [];
      const host = {
        title: '目的',
        lead: '選んだプロジェクトの目的です。',
        sourceNotice: { label: '対象', text: 'Atlas導入（一覧で切り替え）' },
        pageActions: [{ text: '書き出す', onClick: () => clicks.push('export') }, { text: '止める', variant: 'danger', disabled: true }],
      };
      const { root, controller, controllerOptions } = await mountWorkspace({ host });
      const wrapper = byClass(root, 'bb-objective-workspace')[0];
      expect(findAll(root, (node) => node.tagName === 'H1')[0].textContent).toBe('目的');
      expect(collectText(byClass(root, 'bb-ws-lead')[0])).toBe('選んだプロジェクトの目的です。');
      // The notice comes right after the page head, before the metrics.
      expect(wrapper.children.map((node) => node.className.split(' ')[0])).toEqual(['bb-ws-page', 'bb-ws-notice', 'bb-ws-summary', 'bb-ws-ledger']);
      expect(collectText(wrapper.children[1])).toBe('対象Atlas導入（一覧で切り替え）');
      const buttons = findButtons(byClass(root, 'bb-ws-page-head')[0]);
      expect(buttons.map((button) => [button.textContent, button.className, button.attributes.disabled ?? null])).toEqual([
        ['再読込', 'bb-ws-button', null],
        ['新しい目的', 'bb-ws-button is-primary', null],
        ['書き出す', 'bb-ws-button', null],
        ['止める', 'bb-ws-button is-danger', ''],
      ]);
      buttons[2].dispatch('click');
      expect(clicks).toEqual(['export']);
      // A host may change its copy in the options it passed and draw again.
      controllerOptions.sourceNotice = { label: '対象', text: 'Beta検証（一覧で切り替え）' };
      controller.render();
      expect(collectText(byClass(root, 'bb-objective-workspace')[0].children[1])).toBe('対象Beta検証（一覧で切り替え）');
    });

    it('keeps today\'s page head without host options', async () => {
      const { root } = await mountWorkspace();
      const wrapper = byClass(root, 'bb-objective-workspace')[0];
      expect(wrapper.children.map((node) => node.className.split(' ')[0])).toEqual(['bb-ws-page', 'bb-ws-summary', 'bb-ws-ledger']);
      expect(collectText(byClass(root, 'bb-ws-lead')[0])).toBe('目指す状態と評価基準を、版つきで確かめて編集します。');
      expect(collectText(byClass(root, 'bb-ws-help-bubble')[0])).toContain('下の「現状と見通し」');
    });

    it('without a rail ignores the host options and draws the same tabs layout', async () => {
      // The tree as a plain value: tags, classes, attributes, text and children (not listeners).
      const shape = (node) => ({
        tag: node.tagName,
        className: node.className,
        attributes: node.attributes,
        text: node.textContent,
        value: node.value,
        disabled: node.disabled,
        hidden: node.hidden,
        children: node.children.map(shape),
      });
      const draw = async (host) => {
        globalThis.document = new FakeDocument();
        const root = new FakeElement('div');
        const { port } = workspacePort();
        const controller = createObjectiveEditorController({ root, port, context: {}, canEdit: true, autoLoad: false, ...host });
        await controller.loadObjectives();
        return JSON.stringify(shape(root)).replace(/bb-ws-help-\d+/g, 'bb-ws-help-ID');
      };
      const plain = await draw({});
      const withHost = await draw({
        title: '目的',
        lead: '別の説明',
        sourceNotice: { label: '対象', text: 'Atlas導入' },
        pageActions: [{ text: '書き出す', onClick: () => {} }],
      });
      expect(withHost).toBe(plain);
      expect(plain).not.toContain('書き出す');
      expect(plain).toContain('目的と評価基準');
    });

    // FakeElement has no layout engine. Measure the actual renderer and shipped CSS.
    const chrome = process.env.CHROME_BIN ?? ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
    it.skipIf(!chrome && !process.env.CI)('keeps objective and knowledge page guides below their buttons and inside the viewport', async () => {
      if (!chrome) throw new Error('Chrome is required in CI; install Chrome or set CHROME_BIN');
      const repo = fileURLToPath(new URL('../../', import.meta.url));
      const temp = mkdtempSync(join(tmpdir(), 'brainbase-objective-layout-'));
      // One Chrome process serves all 36 measurements (2 pages x 2 CSS orders x 9 widths).
      // Each measurement gets its own browser context and tab, so no page state is shared.
      const browser = spawn(chrome, [
        '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
        '--no-first-run', '--no-default-browser-check', '--allow-file-access-from-files',
        '--disable-background-networking', '--disable-extensions', '--no-proxy-server',
        `--user-data-dir=${temp}/profile`, '--window-size=1280,800',
        '--remote-debugging-pipe',
      ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
      let id = 0;
      let buffer = '';
      const pending = new Map();
      const loadWaiters = new Map();
      const send = (method, params = {}, sessionId, limit = 10000) => new Promise((resolve, reject) => {
        const requestId = ++id;
        const timeout = setTimeout(() => {
          pending.delete(requestId);
          reject(new Error(`Chrome timed out: ${method}`));
        }, limit);
        pending.set(requestId, {
          resolve: result => { clearTimeout(timeout); resolve(result); },
          reject: error => { clearTimeout(timeout); reject(error); },
        });
        browser.stdio[3].write(JSON.stringify({ id: requestId, method, params, sessionId }) + '\0');
      });
      // Wait for the fixture's own load event so the measurement never runs in the previous document.
      const loaded = sessionId => new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          loadWaiters.delete(sessionId);
          reject(new Error('Chrome timed out: Page.loadEventFired'));
        }, 10000);
        loadWaiters.set(sessionId, () => { clearTimeout(timeout); resolve(); });
      });
      browser.stdio[4].on('data', chunk => {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf('\0')) >= 0) {
          const message = JSON.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
          if (message.method === 'Page.loadEventFired') {
            const waiter = loadWaiters.get(message.sessionId);
            loadWaiters.delete(message.sessionId);
            waiter?.();
            continue;
          }
          const request = pending.get(message.id);
          if (!request) continue;
          pending.delete(message.id);
          if (message.error) request.reject(new Error(JSON.stringify(message.error)));
          else request.resolve(message.result);
        }
      });
      try {
        // Chrome answers nothing until it has started, which took over 10s beside the full suite in CI.
        // Only this first answer may take longer; a Chrome that exits instead fails at once.
        await Promise.race([
          send('Browser.getVersion', {}, undefined, 60000),
          new Promise((_, reject) => {
            browser.once('error', reject);
            browser.once('exit', (code, signal) => reject(new Error(`Chrome exited before it was ready: ${code ?? signal}`)));
          }),
        ]);
        for (const [page, sharedLast] of [
          ['objective', false], ['objective', true], ['knowledge', false], ['knowledge', true],
        ]) {
          const styles = ['brainbase-tokens', ...(sharedLast
            ? ['objective-editor', 'outcome-knowledge', 'workspace-kit']
            : ['workspace-kit', 'objective-editor', 'outcome-knowledge'])];
          const fixture = `${temp}/${page}-${sharedLast ? 'shared-last' : 'shared-first'}.html`;
          writeFileSync(fixture, `<!doctype html><meta charset="utf-8">
            ${styles.map(name => `<link rel="stylesheet" href="${pathToFileURL(`${repo}ui/${name}.css`)}">`).join('')}
            <div id="root"></div><pre id="measurements"></pre>
            <script type="module">
              import { createObjectiveEditorController } from '${pathToFileURL(`${repo}ui/objective-editor.js`)}';
              import { createKnowledgeOverviewController } from '${pathToFileURL(`${repo}ui/outcome-knowledge.js`)}';
              const controller = ${page === 'objective' ? 'createObjectiveEditorController' : 'createKnowledgeOverviewController'}({ root: document.querySelector('#root'), port: {}, autoLoad: false });
              controller.render();
              document.querySelector('.bb-ws-help-button').click();
              setTimeout(() => {
                const rect = selector => {
                  const { left, right, top, bottom, width } = document.querySelector(selector).getBoundingClientRect();
                  return { left, right, top, bottom, width };
                };
                document.querySelector('#measurements').textContent = JSON.stringify({
                  button: rect('.bb-ws-help-button'), bubble: rect('.bb-ws-help-bubble'),
                  guide: rect('.bb-ws-help'), header: rect('.bb-ws-page-head'),
                  visible: getComputedStyle(document.querySelector('.bb-ws-help-bubble')).visibility,
                  viewport: innerWidth,
                });
              }, 200);
            </script>`);
          for (const width of [1280, 900, 760, 740, 721, 720, 700, 600, 320]) {
            const { browserContextId } = await send('Target.createBrowserContext');
            let measurements;
            try {
              const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
              const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
              await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId);
              await send('Page.enable', {}, sessionId);
              const load = loaded(sessionId);
              await send('Page.navigate', { url: pathToFileURL(fixture).href }, sessionId);
              await load;
              const result = await send('Runtime.evaluate', {
                expression: `new Promise(resolve => {
                  const timer = setInterval(() => {
                    const text = document.querySelector('#measurements')?.textContent;
                    if (text) { clearInterval(timer); resolve(JSON.parse(text)); }
                  }, 20);
                })`,
                awaitPromise: true, returnByValue: true,
              }, sessionId);
              expect(result.exceptionDetails).toBeUndefined();
              measurements = result.result.value;
            } finally {
              await send('Target.disposeBrowserContext', { browserContextId });
            }
            const { button, bubble, guide, header, visible, viewport } = measurements;
            expect(viewport).toBe(width);
            expect(visible).toBe('visible');
            expect(bubble.top - button.bottom).toBeGreaterThanOrEqual(7);
            expect(bubble.top - button.bottom).toBeLessThanOrEqual(9);
            expect(Math.abs(button.right - bubble.right), `adjacent edges at ${width}px`).toBeLessThanOrEqual(1);
            expect(bubble.right, `${page}, sharedLast=${sharedLast}, ${width}px right`).toBeLessThanOrEqual(viewport);
            expect(bubble.left, `${page}, sharedLast=${sharedLast}, ${width}px left`).toBeGreaterThanOrEqual(0);
            expect(guide.width).toBeCloseTo(16, 0);
            if (viewport > 760) expect(header.right - button.right).toBeLessThanOrEqual(26);
          }
        }
      } finally {
        if (browser.exitCode === null && browser.signalCode === null) {
          const exited = new Promise(resolve => browser.once('exit', resolve));
          // Close through the protocol so Chrome's helper processes finish writing the
          // profile before it exits; killing only the main process left the cache being
          // written while the profile was removed (ENOTEMPTY).
          await send('Browser.close').catch(() => browser.kill());
          await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 10000))]);
          if (browser.exitCode === null && browser.signalCode === null) {
            browser.kill('SIGKILL');
            await exited;
          }
        }
        rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
      }
      // Reusing one Chrome was not enough on the shared CI runner: on a busy run this test
      // took 43.6s in one job and passed 60s in another. Each Chrome call still fails at 10s.
    }, 180000);

    it('without a rail keeps the tabs layout and never draws the workspace pattern', async () => {
      globalThis.document = new FakeDocument();
      const root = new FakeElement('div');
      const { port } = workspacePort();
      const controller = createObjectiveEditorController({ root, port, context: {}, canEdit: true, autoLoad: false });
      await controller.loadObjectives();
      expect(root.children[0].className).toBe('objective-editor-root');
      expect(findAll(root, (node) => node.tagName === 'H1')[0].textContent).toBe('目的と評価基準');
      expect(byClass(root, 'objective-editor-tab').map((tab) => tab.textContent)).toEqual(['目的一覧', '目的を編集', 'Story参照']);
      expect(byClass(root, 'bb-ws-ledger')).toHaveLength(0);
      expect(byClass(root, 'bb-ws-page-head')).toHaveLength(1);
      const guide = byClass(root, 'bb-ws-help')[0];
      expect(guide.parentNode.className).toBe('bb-ws-page-side');
      expect(guide.className.split(/\s+/)).toContain('is-page-guide');
      expect(guide.children[0].textContent).toBe('？');
      expect(collectText(guide)).toContain('現状の理解（観測や仮説）とは分けて扱います。');
      // The first objective is not opened by itself in the tabs layout.
      expect(controller.state.view).toBe('list');
      expect(controller.state.selectedId).toBeNull();
    });
  });
});

it('places the downward page guide beside status outside header copy', () => {
  globalThis.document = new FakeDocument();
  const root = new FakeElement('div');
  createObjectiveEditorController({ root, port: {}, context: {}, autoLoad: false });
  const header = findAll(root, node => node.className.includes('objective-editor-header '))[0];
  const side = header.children.find(node => node.className.includes('bb-ws-page-side'));
  expect(side).toBeDefined();
  const guide = findAll(side, node => node.className.includes('is-page-guide'))[0];
  expect(guide).toBeDefined();
  expect(guide.children[0].textContent).toBe('？');
  expect(side.children).toHaveLength(2);
});
