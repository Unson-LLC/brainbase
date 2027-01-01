import { describe, it, expect } from 'vitest';
import { knowledgeDirectoryToolbar, knowledgeRegistrationChooser } from '../../ui/knowledge-directory.js';

class Element extends EventTarget {
  children = [];
  attributes = {};
  value = '';
  className = '';
  classList = {
    add: name => { this.className += ' ' + name; },
    remove: name => { this.className = this.className.split(' ').filter(c => c !== name).join(' '); },
  };

  constructor(tagName) {
    super();
    this.tagName = tagName;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'disabled') this.disabled = true;
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  remove() { this.removed = true; }
  focus() {}
  fire(type) { this.dispatchEvent(new Event(type)); }
  descendants() { return this.children.flatMap(child => [child, ...child.descendants()]); }
}

function documentStub() {
  return { body: new Element('body'), createElement: tag => new Element(tag) };
}

const options = select => select.children.map(option => [option.attributes.value, option.textContent]);
const projects = [{ code: 'a', name: 'Alpha' }, { code: 'b', name: 'Beta' }];

describe('knowledgeDirectoryToolbar', () => {
  it('renders an empty search and unfiltered defaults without optional controls', () => {
    const { root, query, destroy } = knowledgeDirectoryToolbar(documentStub(), {
      filters: { scope: 'all', status: 'active' },
    });
    const [search, chips, filter, register] = root.children;
    expect(root.children).toHaveLength(4);
    expect(search.children).toContain(query);
    expect(query.attributes).toMatchObject({ type: 'search', maxlength: '200' });
    expect(query.value).toBe('');
    expect(chips.children).toHaveLength(0);
    expect(filter.children[0].className.split(' ')).not.toContain('is-filtered');
    expect(register.textContent).toBe('＋ 知識を登録');
    const fields = root.descendants().filter(node => node.tagName === 'select');
    expect(fields.map(field => [field.attributes.name, field.value])).toEqual([
      ['knowledge_project', ''], ['scope', 'all'], ['status', 'active'],
    ]);
    expect(options(fields[0])).toEqual([['', 'すべてのプロジェクト']]);
    destroy();
  });

  it.each([
    ['a', 'all', 'active', ['Alpha ×']],
    ['', 'organization', 'active', ['組織共通 ×']],
    ['', 'all', 'all', ['すべて ×']],
    ['missing', 'project', 'inactive', ['missing ×', 'プロジェクトの記録 ×', '現在は非適用 ×']],
  ])('marks active filters and clears each independently for %s/%s/%s', (projectCode, scope, status, labels) => {
    const filters = Object.freeze({ q: 'test', scope, status });
    const changes = [];
    const { root, destroy } = knowledgeDirectoryToolbar(documentStub(), {
      filters, projects, projectCode,
      onProject: (code, current) => changes.push([code, current]),
      onChange: next => changes.push(next),
    });
    const [, chips, filter] = root.children;
    expect(filter.children[0].className.split(' ')).toContain('is-filtered');
    expect(chips.children.map(chip => chip.textContent)).toEqual(labels);
    for (const chip of chips.children) chip.fire('click');
    const expected = [];
    if (projectCode) expected.push([null, filters]);
    if (scope !== 'all') expected.push({ ...filters, scope: 'all' });
    if (status !== 'active') expected.push({ ...filters, status: 'active' });
    expect(changes).toEqual(expected);
    destroy();
  });

  it('reuses the supplied input, appends actions and submits only committed changes', () => {
    const doc = documentStub();
    const queryInput = doc.createElement('input');
    const action = doc.createElement('button');
    const filters = { q: '', scope: 'project', status: 'active' };
    const calls = [];
    const toolbar = knowledgeDirectoryToolbar(doc, {
      filters, queryInput, actions: [action],
      onChange: next => calls.push(next), onRegister: () => calls.push('register'),
    });
    expect(toolbar.query).toBe(queryInput);
    expect(toolbar.root.children.at(-1)).toBe(action);
    toolbar.root.children.at(-2).fire('click');
    queryInput.fire('input');
    queryInput.fire('compositionstart');
    queryInput.value = '知識';
    queryInput.fire('input');
    expect(toolbar.isComposing).toBe(true);
    expect(calls).toEqual(['register']);
    queryInput.fire('compositionend');
    expect(toolbar.isComposing).toBe(false);
    toolbar.destroy();
    queryInput.value = 'other';
    queryInput.fire('input');
    expect(calls).toEqual(['register', { ...filters, q: '知識' }]);
  });
});

describe('knowledgeRegistrationChooser', () => {
  function choose(candidates) {
    const selections = [];
    const dialog = knowledgeRegistrationChooser(documentStub(), {
      projects: candidates, onSelect: code => selections.push(code),
    });
    const nodes = dialog.descendants();
    const select = nodes.find(node => node.tagName === 'select');
    const next = nodes.find(node => node.textContent === '登録内容へ');
    const status = nodes.find(node => node.attributes.role === 'status');
    return { dialog, select, next, status, selections };
  }

  it('explains an empty candidate list and rejects submission', () => {
    const { dialog, select, next, status, selections } = choose([]);
    expect(options(select)).toEqual([['', '選択してください']]);
    expect(status.textContent).toBe('登録先に選べるプロジェクトを確認できません。');
    expect(next.disabled).toBe(true);
    next.fire('click');
    expect(selections).toEqual([]);
    expect(dialog.open).toBe(true);
    dialog.dispose();
  });

  it('requires an explicit choice even for one project and rechecks the code on submit', () => {
    const { dialog, select, next, status, selections } = choose([projects[1]]);
    expect(status).toBeUndefined();
    expect(options(select)).toEqual([['', '選択してください'], ['b', 'Beta']]);
    expect(select.value).toBe('');
    expect(next.disabled).toBe(true);
    select.value = 'b';
    select.fire('change');
    expect(next.disabled).toBe(false);
    select.value = 'a';
    next.fire('click');
    expect(dialog.open).toBe(true);
    expect(selections).toEqual([]);
    select.fire('change');
    expect(next.disabled).toBe(true);
    select.value = 'b';
    select.fire('change');
    next.fire('click');
    expect(selections).toEqual(['b']);
    expect(dialog.removed).toBe(true);
  });
});
