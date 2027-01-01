import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createKnowledgeOutcomeController, normalizeKnowledgeItem, renderKnowledgeDetail } from '../../ui/outcome-knowledge.js';

class FakeElement {
  constructor(tagName) {
    Object.assign(this, { tagName: tagName.toUpperCase(), children: [], attributes: {}, listeners: {}, className: '', textContent: '', value: '', checked: false, disabled: false, hidden: false });
  }
  append(...children) { this.children.push(...children.filter(Boolean)); }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'value') this.value = String(value); }
  addEventListener(name, callback) { this.listeners[name] = callback; }
  dispatch(name) { return this.listeners[name]?.({ preventDefault() {}, target: this }); }
  reportValidity() { return true; }
  get firstChild() { return this.children[0] ?? null; }
  get lastChild() { return this.children.at(-1) ?? null; }
}

const findAll = (node, test) => [...(test(node) ? [node] : []), ...node.children.flatMap((child) => findAll(child, test))];
const textOf = (node) => `${node.textContent}${node.children.map(textOf).join('')}`;
const UNREADABLE = '読み取れない部分があります';
const URI = 'https://example.test/guide';
const OTHER = 'https://example.test/other';
const VALUES = { type: 'decision', title: '見本', summary: '要旨', scope: 'project', selection: 'create' };

let previousDocument;
beforeEach(() => { previousDocument = globalThis.document; globalThis.document = { createElement: (tag) => new FakeElement(tag) }; });
afterEach(() => { if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument; });

/** Opens one stored draft through the real controller; the synthetic server keeps what it is sent. */
async function openDraft(stored, overrides = {}) {
  let draft = { draft_id: 'draft-1', kind: 'decision', title: '見本', summary: '要旨', content: '本文', applicability: { scope: 'project' }, source_pointer: stored, relations: [], revision: 1, status: 'draft', ...overrides };
  const sent = [];
  let conflictOnce = null;
  const api = async () => structuredClone(draft);
  const apiMutation = async (path, { method, body }) => {
    sent.push({ path, method, body: structuredClone(body) });
    if (method === 'PATCH') {
      if (conflictOnce) { draft = { ...draft, ...conflictOnce, revision: draft.revision + 1 }; conflictOnce = null; throw Object.assign(new Error('conflict'), { status: 409, code: 'version_conflict' }); }
      draft = { ...draft, ...structuredClone(body), revision: draft.revision + 1 };
      return structuredClone(draft);
    }
    if (path.endsWith('/capture/proposal')) return { proposal: { title: '見本' }, source: { kind: 'capture_input' } };
    return { status: 'saved' };
  };
  const root = new FakeElement('div');
  const controller = createKnowledgeOutcomeController({ root, project: { code: 'sample' }, api, apiMutation, autoLoad: false, resolveDecisionDomain: () => 'product' });
  await controller.resumeDraft('draft-1');
  const field = (name) => findAll(root, (node) => node.attributes.name === name)[0];
  return {
    controller, root, sent, field,
    edit(name, value) { const control = field(name); control.value = value; control.dispatch('input'); },
    async save() { await controller.saveCandidate(VALUES); return sent.at(-1).body.source_pointer; },
    /** Someone else saves `changes` just before the next save. */
    conflictNext(changes = {}) { conflictOnce = changes; },
    shown: () => findAll(root, (node) => /^source_(pointer|kind)/u.test(node.attributes.name ?? '')).map((node) => node.value),
  };
}

const document = { uri: URI, kind: 'document' };
const detailed = { ...document, publication_id: 'pub-1', item_id: 'item-1', locator: { page: 3 } };

describe('draft sources survive opening and saving', () => {
  it.each([
    ['an object', document, document, [URI, 'document']],
    ['an object with other fields', detailed, detailed, [URI, 'document']],
    ['an object without a kind', { uri: URI }, { uri: URI }, [URI, '']],
    ['a text, in the object form the receiver stores', URI, { uri: URI }, [URI, '']],
    ['another address field', { url: URI, kind: 'url' }, { url: URI, kind: 'url' }, [URI, 'url']],
    ['several sources', [detailed, OTHER], [detailed, OTHER], [URI, 'document', OTHER, '']],
    ['no source', null, null, ['', '']],
    ['an empty object', {}, {}, ['', '']],
  ])('shows and sends %s unchanged', async (_name, stored, expected, shown) => {
    const draft = await openDraft(stored);
    expect(draft.shown()).toEqual(shown);
    expect(textOf(draft.root)).not.toContain(UNREADABLE);
    expect(await draft.save()).toEqual(expected);
    expect(await draft.save()).toEqual(expected);
  });

  it('keeps the source when only the text changes, and when committing', async () => {
    const draft = await openDraft(detailed);
    draft.edit('input_text', '直した本文');
    await draft.controller.commitCandidate(VALUES);
    expect(draft.sent[0].body).toMatchObject({ content: '直した本文', source_pointer: detailed });
  });

  it('shows the stored source in the review panel too', async () => {
    const draft = await openDraft([document, { uri: OTHER, kind: 'url' }]);
    const review = findAll(draft.root, (node) => node.className === 'knowledge-review-panel')[0];
    expect(textOf(review)).toContain(URI);
    expect(textOf(review)).toContain(OTHER);
  });
});

describe('edited draft sources', () => {
  it.each([
    ['rewrites only the address', detailed, { source_pointer: OTHER }, { ...detailed, uri: OTHER }],
    ['rewrites only the kind', detailed, { source_kind: 'url' }, { ...detailed, kind: 'url' }],
    ['removes only the kind', document, { source_kind: '' }, { uri: URI }],
    ['removes the source', detailed, { source_pointer: '' }, null],
    ['adds a source', null, { source_pointer: ` ${URI} ` }, { uri: URI }],
    ['adds a source with a kind', null, { source_pointer: URI, source_kind: 'document' }, document],
    ['adds a kind to a text source', URI, { source_kind: 'document' }, document],
    ['rewrites a text source', URI, { source_pointer: OTHER }, { uri: OTHER }],
    ['rewrites one of several', [detailed, OTHER], { source_pointer: 'docs/a.md' }, [{ ...detailed, uri: 'docs/a.md' }, OTHER]],
    ['removes one of several', [detailed, OTHER], { source_pointer: '' }, [OTHER]],
    ['edits a later one', [URI, document], { source_kind_2: 'url' }, [URI, { uri: URI, kind: 'url' }]],
    ['removes all of several', [document, OTHER], { source_pointer: '', source_pointer_2: '' }, null],
  ])('%s', async (_name, stored, edits, expected) => {
    const draft = await openDraft(stored);
    for (const [name, value] of Object.entries(edits)) draft.edit(name, value);
    draft.controller.render();
    expect(await draft.save()).toEqual(expected);
    // The next save starts from the saved value and must not apply the edit twice.
    expect(await draft.save()).toEqual(expected);
  });

  // A finished background read redraws the form between two inputs.
  describe.each([['without a redraw', () => {}], ['with a redraw', (draft) => draft.controller.render()], ['with a finished read', (draft) => draft.controller.loadAuthorityDomains()]])('%s between inputs', (_when, between) => {
    it.each([
      ['a cleared address typed again', detailed, [['source_pointer', ''], ['source_pointer', OTHER]], { ...detailed, uri: OTHER }],
      ['a cleared address put back', detailed, [['source_pointer', ''], ['source_pointer', URI]], detailed],
      ['a cleared kind put back', detailed, [['source_kind', ''], ['source_kind', 'document']], detailed],
      ['a cleared entry of several typed again', [detailed, OTHER], [['source_pointer', ''], ['source_pointer', 'docs/a.md']], [{ ...detailed, uri: 'docs/a.md' }, OTHER]],
      ['two entries of several edited', [detailed, OTHER], [['source_pointer', ''], ['source_pointer_2', 'docs/b.md']], [{ uri: 'docs/b.md' }]],
      ['a nested source cleared and typed again', { uri: detailed }, [['source_pointer', ''], ['source_pointer', OTHER]], { ...detailed, uri: OTHER }],
      ['an unreadable source typed over and cleared', { uri: { id: 7 } }, [['source_pointer', OTHER], ['source_pointer', '']], { uri: { id: 7 } }],
      ['a source that stays cleared', detailed, [['source_pointer', ''], ['input_text', '直した本文']], null],
    ])('%s', async (_name, stored, edits, expected) => {
      const draft = await openDraft(stored);
      for (const [name, value] of edits) { draft.edit(name, value); await between(draft); expect(draft.field(name).value).toBe(value); }
      expect(await draft.save()).toEqual(expected);
      expect(await draft.save()).toEqual(expected);
    });
  });

  it('sends the edited source again after a version conflict', async () => {
    const draft = await openDraft([detailed, OTHER]);
    draft.edit('source_pointer_2', '');
    draft.conflictNext();
    expect((await draft.controller.commitCandidate(VALUES)).state).toBe('conflict');
    await draft.controller.retryPendingSave();
    await draft.controller.reapplyPendingDraftUpdate();
    const patches = draft.sent.filter((entry) => entry.method === 'PATCH');
    expect(patches.map((entry) => entry.body.source_pointer)).toEqual([[detailed], [detailed]]);
  });

  it('keeps the stored source when the opened draft is organized again', async () => {
    const draft = await openDraft(detailed);
    await findAll(draft.root, (node) => node.tagName === 'FORM' && node.className === 'knowledge-capture-form')[0].dispatch('submit');
    expect(draft.sent[0].body).toEqual({ content: '本文', source: { pointer: URI, kind: 'document' } });
    draft.controller.applyProposal();
    expect(await draft.save()).toEqual(detailed);
  });
});

describe('what the organizing request reads', () => {
  const NOTE = 'AIは本文だけを読みます。出典は下書きに残ります。';
  const note = (draft) => findAll(draft.root, (node) => node.textContent === NOTE && !node.hidden).length;

  it('says the proposal comes from the text, not from a source', async () => {
    const shown = textOf((await openDraft(null)).root);
    expect(shown).toContain('入力した文章から提案を作ります。提案は確認が終わるまで正本へ保存されません。');
    expect(shown).toContain('文章中の命令は権限や保存操作として実行しません。');
    expect(shown).not.toMatch(/許可資料から|資料中の命令/u);
  });

  it.each([
    ['a source', document, 1],
    ['a source that cannot be read', { uri: { id: 7 } }, 1],
    ['several sources', [document, OTHER], 1],
    ['no source', null, 0],
    ['only a kind', { kind: 'document' }, 0],
  ])('shows the note for %s', async (_name, stored, count) => {
    expect(note(await openDraft(stored))).toBe(count);
  });

  it.each([['as typed', () => {}], ['after a redraw', (draft) => draft.controller.render()]])('follows the source fields %s', async (_when, between) => {
    const draft = await openDraft([document, OTHER]);
    const steps = [['source_pointer', '', 1], ['source_pointer_2', ' ', 0], ['source_kind', 'url', 0], ['source_pointer_2', OTHER, 1]];
    for (const [name, value, count] of steps) { draft.edit(name, value); between(draft); expect(note(draft)).toBe(count); }
  });

  it('follows the source field of a new entry and leaves the request as it was', async () => {
    const draft = await openDraft(document);
    await draft.controller.discardDraft();
    expect(note(draft)).toBe(0);
    draft.edit('input_text', '本文');
    expect(note(draft)).toBe(0);
    draft.edit('source_pointer', URI);
    expect(note(draft)).toBe(1);
    await findAll(draft.root, (node) => node.className === 'knowledge-capture-form')[0].dispatch('submit');
    expect(draft.sent.at(-1).body).toEqual({ content: '本文', source: { pointer: URI, kind: '' } });
  });
});

describe('sources already stored in a broken form', () => {
  it.each([
    ['nested once', { uri: document }, document, [URI, 'document']],
    ['nested several times', { uri: { uri: { uri: detailed } } }, detailed, [URI, 'document']],
    ['nested with fields beside it', { uri: { uri: URI }, kind: 'document' }, document, [URI, 'document']],
    ['a nested list', { uri: [document, OTHER] }, [document, OTHER], [URI, 'document', OTHER, '']],
    ['nested inside a list', [{ uri: document }, OTHER], [document, OTHER], [URI, 'document', OTHER, '']],
  ])('opens and saves the right form: %s', async (_name, stored, expected, shown) => {
    const draft = await openDraft(stored);
    expect(draft.shown()).toEqual(shown);
    expect(textOf(draft.root)).not.toContain(UNREADABLE);
    expect(await draft.save()).toEqual(expected);
  });

  it.each([
    ['an address of an unknown shape', { uri: { id: 7 }, kind: 'document' }],
    ['an empty nested address', { uri: {} }],
    ['two different kinds', { uri: { uri: URI, kind: 'document' }, kind: 'url' }],
    ['a record without an address', { type: 'event_set', event_ids: ['e-1'] }],
    ['a lost address', { uri: '[object Object]' }],
    ['a kind that is not text', { uri: URI, kind: { name: 'document' } }],
    ['a number', 7],
    ['one unknown entry of a list', [document, 7]],
  ])('says so and keeps the value: %s', async (_name, stored) => {
    const draft = await openDraft(stored);
    expect(draft.shown().join()).not.toContain('[object');
    expect(textOf(draft.root)).not.toContain('[object');
    expect(textOf(draft.root)).toContain(UNREADABLE);
    draft.edit('input_text', '直した本文');
    expect(await draft.save()).toEqual(stored);
  });

  it('replaces only the address of an unreadable source when one is typed', async () => {
    const draft = await openDraft({ uri: '[object Object]', kind: 'document', item_id: 'item-1' });
    draft.edit('source_pointer', OTHER);
    expect(await draft.save()).toEqual({ uri: OTHER, kind: 'document', item_id: 'item-1' });
  });
});

it('continues a stopped save without sending the source', async () => {
  const draft = await openDraft(document, { status: 'saving', save_idempotency_key: 'key-1', save_decision_domain: 'product' });
  expect(draft.shown()).toEqual([URI, 'document']);
  await draft.controller.continueStoppedSave();
  expect(draft.sent).toEqual([{ path: '/api/projects/sample/knowledge/drafts/draft-1/save', method: 'POST', body: { revision: 1, decision_domain: 'product' } }]);
});

it('shows the address of a canonical record whose pointer is an object', () => {
  const root = new FakeElement('div');
  renderKnowledgeDetail(root, normalizeKnowledgeItem({ id: 'k-1', title: '見本', version: 1, source: { pointer: { uri: URI, kind: 'document' }, kind: 'document' } }));
  expect(textOf(root)).toContain(URI);
  expect(textOf(root)).not.toContain('[object');
});

describe('sources of the version read after a save conflict', () => {
  const DIFFERENT = '最新版と出典が違います';
  const REPLACED = '保存すると、保持中の出典に置き換わります。';
  const REMOVED = '保存すると、最新版の出典は消えます。';
  const notice = (draft) => textOf(findAll(draft.root, (node) => node.attributes.role === 'alert')[0]);
  // Both ways a draft is written: saving to the canonical store, and saving only the draft.
  const WAYS = [
    ['the canonical save', async (draft) => { await draft.controller.commitCandidate(VALUES); await draft.controller.retryPendingSave(); }, (draft) => draft.controller.reapplyPendingDraftUpdate()],
    ['the draft save', async (draft) => { await draft.controller.saveCandidate(VALUES); await findAll(draft.root, (node) => node.tagName === 'BUTTON' && node.textContent === '再試行')[0].dispatch('click'); await vi.waitFor(() => expect(draft.controller.state.candidate.state).toBe('conflict')); }, (draft) => draft.controller.saveCandidate(VALUES)],
  ];

  describe.each(WAYS)('in %s', (_way, conflict, again) => {
    it.each([
      ['an object', document, { source_pointer: { uri: OTHER, kind: 'url' } }, {}, [`確認した最新版の出典: Webページ / ${OTHER}`, `保持中の出典: 文書 / ${URI}`, DIFFERENT, REPLACED]],
      ['a text', document, { source_pointer: OTHER }, {}, [`確認した最新版の出典: ${OTHER}`, DIFFERENT, REPLACED]],
      ['several', document, { source_pointer: [document, OTHER] }, {}, [`確認した最新版の出典（1件目）: 文書 / ${URI}`, `確認した最新版の出典（2件目）: ${OTHER}`, `保持中の出典: 文書 / ${URI}`, DIFFERENT, REPLACED]],
      ['a nested one', document, { source_pointer: { uri: { uri: OTHER } } }, {}, [`確認した最新版の出典: ${OTHER}`, DIFFERENT]],
      ['none any more', document, { source_pointer: null }, {}, ['確認した最新版の出典: なし', DIFFERENT, REPLACED]],
      ['a new one while the draft has none', null, { source_pointer: document }, {}, [`確認した最新版の出典: 文書 / ${URI}`, '保持中の出典: なし', DIFFERENT, REMOVED]],
      ['one while the input was cleared', document, { source_pointer: { ...document, uri: OTHER } }, { source_pointer: '' }, [`確認した最新版の出典: 文書 / ${OTHER}`, '保持中の出典: なし', REMOVED]],
      ['an unreadable one', document, { source_pointer: { uri: { id: 7 } } }, {}, ['確認した最新版の出典: 読み取れない出典', DIFFERENT, REPLACED]],
      ['another field only', detailed, { source_pointer: { ...detailed, item_id: 'item-2' } }, {}, ['最新版の出典は、参照先と種別以外が違います', REPLACED]],
      ['the edited input', document, { source_pointer: document }, { source_pointer: OTHER }, [`確認した最新版の出典: 文書 / ${URI}`, `保持中の出典: 文書 / ${OTHER}`, DIFFERENT, REPLACED]],
      ['a source in the older field', document, { source_pointer: undefined, source: { kind: 'url', url: OTHER } }, {}, [`確認した最新版の出典: Webページ / ${OTHER}`, DIFFERENT]],
      ['a version without any source field', document, { source_pointer: undefined }, {}, ['確認した最新版の出典: 確認できません', '最新版の出典を確認できません。', REPLACED]],
    ])('shows %s', async (_name, stored, latest, edits, texts) => {
      const draft = await openDraft(stored);
      for (const [name, value] of Object.entries(edits)) draft.edit(name, value);
      draft.conflictNext(latest);
      await conflict(draft);
      for (const text of texts) expect(notice(draft)).toContain(text);
      expect(notice(draft)).not.toContain('[object');
    });

    it.each([
      ['the same', detailed, detailed],
      ['the same with its fields in another order', detailed, { locator: { page: 3 }, item_id: 'item-1', kind: 'document', publication_id: 'pub-1', uri: URI }],
      ['the same as a text', URI, { uri: URI }],
      ['none on both sides', null, null],
    ])('does not warn about %s', async (_name, stored, latest) => {
      const draft = await openDraft(stored);
      draft.conflictNext({ source_pointer: latest });
      await conflict(draft);
      expect(notice(draft)).toContain('確認した最新版の出典: ');
      expect(notice(draft)).not.toMatch(/違います|置き換わります|消えます/u);
    });

    it('sends nothing until asked, and then the kept source on the version that was shown', async () => {
      const draft = await openDraft(detailed);
      draft.conflictNext({ source_pointer: { uri: OTHER } });
      await conflict(draft);
      const patches = () => draft.sent.filter((entry) => entry.method === 'PATCH').map((entry) => [entry.body.revision, entry.body.source_pointer]);
      expect(patches()).toEqual([[1, detailed]]);
      await again(draft);
      expect(patches()).toEqual([[1, detailed], [2, detailed]]);
    });

    it('shows the newer source when the save conflicts once more', async () => {
      const draft = await openDraft(document);
      draft.conflictNext({ source_pointer: { uri: OTHER } });
      await conflict(draft);
      draft.conflictNext({ source_pointer: { uri: 'docs/newest.md' } });
      await again(draft);
      // The version shown before is no longer the latest one.
      expect(textOf(draft.root)).not.toContain('確認した最新版の出典');
      await (draft.controller.state.commit.pending_draft_update ? draft.controller.retryPendingSave() : conflictRead(draft));
      expect(notice(draft)).toContain('確認した最新版の出典: docs/newest.md');
      expect(notice(draft)).not.toContain(OTHER);
    });
  });

  async function conflictRead(draft) {
    await findAll(draft.root, (node) => node.tagName === 'BUTTON' && node.textContent === '再試行')[0].dispatch('click');
    await vi.waitFor(() => expect(draft.controller.state.candidate.latest_draft_metadata).toBeTruthy());
  }

  it('compares with what is typed after the latest version was read', async () => {
    const draft = await openDraft(document);
    draft.conflictNext({ source_pointer: { ...document, uri: OTHER } });
    await draft.controller.saveCandidate(VALUES);
    await conflictRead(draft);
    expect(notice(draft)).toContain(DIFFERENT);
    draft.edit('source_pointer', OTHER);
    draft.controller.render();
    expect(notice(draft)).not.toContain(DIFFERENT);
  });
});
