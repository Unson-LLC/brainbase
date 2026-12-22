/*
 * A small DOM stand-in for the Shape C W2-10 invariant tests (world model, minutes lineage
 * and storage).  It covers what those screens and the workspace kit use: append/appendChild,
 * replaceChildren, removeChild, attributes and event listeners.
 */
export class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.parentNode = null;
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.type = '';
    this.hidden = false;
    this.disabled = false;
  }

  get firstChild() { return this.children[0] ?? null; }

  append(...children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      if (typeof child === 'string') {
        const node = new FakeElement('#text');
        node.textContent = child;
        this.append(node);
        continue;
      }
      child.parentNode?.removeChild?.(child);
      child.parentNode = this;
      this.children.push(child);
    }
  }

  appendChild(child) {
    this.append(child);
    return child;
  }

  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentNode = null;
    return child;
  }

  remove() { this.parentNode?.removeChild(this); }

  replaceChildren(...children) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.append(...children);
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'value') this.value = String(value);
  }

  getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; }

  removeAttribute(name) { delete this.attributes[name]; }

  addEventListener(name, callback) { this.listeners.set(name, callback); }

  removeEventListener(name) { this.listeners.delete(name); }

  dispatch(name, event = {}) { return this.listeners.get(name)?.({ preventDefault() {}, target: this, ...event }); }

  click() { return this.dispatch('click'); }
}

export class FakeDocument {
  createElement(tagName) { return new FakeElement(tagName); }
  createTextNode(value) {
    const node = new FakeElement('#text');
    node.textContent = String(value);
    return node;
  }
}

export function collectText(node) {
  if (!node) return '';
  return `${node.textContent ?? ''}${(node.children ?? []).map(collectText).join('')}`;
}

export function findAll(node, predicate) {
  const found = [];
  if (!node) return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) found.push(...findAll(child, predicate));
  return found;
}

export const byClass = (node, className) => findAll(node, (element) => String(element?.className ?? '').split(' ').includes(className));
export const buttonNamed = (node, label) => findAll(node, (element) => element.tagName === 'BUTTON' && collectText(element).includes(label))[0];
export const skeletons = (node) => byClass(node, 'bb-ws-skeleton');

export function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** A promise the test resolves (or rejects) when it chooses. */
export function held() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

export async function settle(rounds = 8) {
  for (let index = 0; index < rounds; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A window that delivers the shared invalidation channel through storage events (another tab). */
export function storageWindow() {
  const listeners = [];
  return {
    addEventListener(name, callback) { if (name === 'storage') listeners.push(callback); },
    removeEventListener(name, callback) {
      const index = listeners.indexOf(callback);
      if (name === 'storage' && index >= 0) listeners.splice(index, 1);
    },
    localStorage: { setItem() {}, removeItem() {} },
    /** Delivers a message as another tab's storage event. */
    fromOtherTab(key, message) {
      for (const callback of [...listeners]) callback({ key, newValue: JSON.stringify(message) });
    },
  };
}
