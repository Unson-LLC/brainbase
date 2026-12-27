import assert from 'node:assert/strict';
import { workspaceCombobox, workspaceFilterPopover } from '../../ui/workspace-kit.js';
import { FakeDocument } from './world-canvas-harness.mjs';

const { test } = process.env.VITEST ? await import('vitest') : await import('node:test');

const options = [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }];
const press = (doc, key, shiftKey = false) => doc.activeElement.dispatch('keydown', { key, shiftKey });

for (const backward of [false, true]) {
  test(`viewport combobox resumes ${backward ? 'Shift+Tab' : 'Tab'} order at the trigger, skipping hidden controls`, () => {
    const doc = new FakeDocument();
    const box = workspaceCombobox(doc, { options, searchable: true, popupPlacement: 'viewport' });
    const before = doc.createElement('button');
    const hidden = doc.createElement('button');
    hidden.hidden = true;
    const ignored = doc.createElement('button');
    ignored.setAttribute('aria-hidden', 'true');
    const after = doc.createElement('button');
    doc.body.append(before, hidden, box.root, ignored, after);

    // The harness has no :not() or :disabled support. Supply the controls in DOM order.
    doc.querySelectorAll = () => doc.body.querySelectorAll('button, input');
    for (const node of doc.querySelectorAll()) {
      const matches = node.matches.bind(node);
      node.matches = selector => selector === ':disabled' ? Boolean(node.disabled) : matches(selector);
    }

    box.trigger.focus();
    press(doc, 'ArrowDown');
    assert.ok(doc.activeElement === box.search);
    const event = press(doc, 'Tab', backward);
    assert.equal(event.defaultPrevented, true);
    assert.equal(box.isOpen, false);
    assert.ok(doc.activeElement === (backward ? before : after));
    box.destroy();
  });
}

for (const searchable of [true, false]) {
  test(`Escape returns from the ${searchable ? 'search field' : 'listbox'} to the combobox, then to the filter trigger`, () => {
    const doc = new FakeDocument();
    const box = workspaceCombobox(doc, { options, searchable, value: 'a' });
    const filter = workspaceFilterPopover(doc, { content: box.root, initialFocus: box.trigger });
    doc.body.append(filter.root);
    filter.control.focus();
    filter.control.click();
    assert.ok(doc.activeElement === box.trigger);
    press(doc, 'ArrowDown');
    assert.ok(doc.activeElement === (searchable ? box.search : box.list));
    press(doc, 'ArrowDown');

    assert.equal(press(doc, 'Escape').defaultPrevented, true);
    assert.equal(box.value, 'a');
    assert.equal(box.trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(filter.isOpen, true);
    assert.ok(doc.activeElement === box.trigger);

    assert.equal(press(doc, 'Escape').defaultPrevented, true);
    assert.equal(filter.control.getAttribute('aria-expanded'), 'false');
    assert.equal(filter.panel.inert, true);
    assert.ok(doc.activeElement === filter.control);
    assert.equal(press(doc, 'Escape').defaultPrevented, false);
    filter.destroy();
    box.destroy();
  });
}
