import { describe, expect, it, vi } from 'vitest';
import { createDirectoryWorkspace } from '../../ui/people-and-companies/directory-workspace.js';
import { FakeDocument, findAll, visibleText } from './graph-ui-harness.mjs';

function mountDirectory(onSearchControl) {
  const doc = new FakeDocument();
  const root = doc.createElement('div');
  const payload = {
    ownCompany: { id: 'acme' },
    people: ['Alex', 'Alice', 'Ben'].map(name => ({
      id: name, name, active: true, companyIds: name === 'Alice' ? [] : ['acme'], projectCount: 0,
    })),
    companies: [{ id: 'acme', name: 'Acme', active: true, kinds: [], memberIds: ['Alex', 'Ben'], projectIds: [], relatedProjects: [] }],
  };
  const render = vi.fn(() => root.replaceChildren(...workspace.directoryWorkspace()));
  const workspace = createDirectoryWorkspace({
    doc, state: { list: { payload } }, can: {}, render, onSearchControl,
    isDisposed: () => false, listNotice: () => null, listStaleNotice: () => null,
    actionButton: () => null, groupTitle: () => null, endedNote: () => null,
    personMark: () => null, companyMark: () => null, kindBadges: () => null,
    nameOf: () => 'Acme', companyChips: () => null,
  });
  render();
  const search = findAll(root, node => node.attributes.type === 'search')[0];
  const rows = () => findAll(root, node => node.className === 'bb-pc-directory-row').map(node => node.attributes['data-key']);
  return { doc, root, workspace, render, search, rows };
}

describe('createDirectoryWorkspace', () => {
  it('renders once when composition ends, even with a trailing input event', () => {
    const { render, search, rows } = mountDirectory();
    render.mockClear();
    search.dispatch('compositionstart');
    search.value = 'Ben';
    search.dispatch('input');
    expect(render).not.toHaveBeenCalled();
    search.dispatch('compositionend');
    expect(rows()).toEqual(['Ben']);
    search.dispatch('input');
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('retains both search and filter across detach and clears both on tab change', () => {
    const { root, workspace, render, search, rows } = mountDirectory();
    search.value = 'Al';
    search.dispatch('input');
    expect(rows()).toEqual(['Alex', 'Alice']);
    findAll(root, node => node.attributes.role === 'radio' && visibleText(node).startsWith('社内'))[0].dispatch('click');
    expect(rows()).toEqual(['Alex']);
    workspace.detach();
    render();
    expect(rows()).toEqual(['Alex']);
    findAll(root, node => node.attributes.role === 'tab')[1].dispatch('click');
    expect(search.value).toBe('');
    expect(rows()).toEqual(['acme']);
  });

  it('restores the original selection only for a focused standalone search', () => {
    const { doc, workspace, search } = mountDirectory();
    expect(workspace.captureSearchFocus()).toBeNull();
    doc.activeElement = search;
    Object.assign(search, { focus: vi.fn(), setSelectionRange: vi.fn(), value: 'Alex', selectionStart: 1, selectionEnd: 3 });
    const restore = workspace.captureSearchFocus();
    doc.activeElement = null;
    search.selectionStart = search.selectionEnd = 0;
    restore();
    expect(search.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(search.setSelectionRange).toHaveBeenCalledWith(1, 3);
  });

  it('leaves focus management to the host when it owns the search control', () => {
    const host = vi.fn();
    const { doc, workspace } = mountDirectory(host);
    doc.activeElement = host.mock.calls[0][0];
    expect(workspace.captureSearchFocus()).toBeNull();
  });
});
