/*
 * A small fake DOM that is enough to mount the meeting minutes table page (pagePresentation: 'table')
 * with its drawer. Selectors support compound tag / .class / [attr] / [attr="value"] parts joined by spaces.
 */
function parseCompound(text) {
  const parts = { tag: null, classes: [], attrs: [] };
  const pattern = /([a-zA-Z][\w-]*)|\.([\w-]+)|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/gy;
  let match;
  while ((match = pattern.exec(text))) {
    if (match[1]) parts.tag = match[1].toUpperCase();
    else if (match[2]) parts.classes.push(match[2]);
    else parts.attrs.push([match[3], match[4] ?? match[5] ?? match[6]]);
    if (pattern.lastIndex === text.length) break;
  }
  return parts;
}

function matchesCompound(node, parts) {
  if (parts.tag && node.tagName !== parts.tag) return false;
  const classes = String(node.className ?? '').split(/\s+/u);
  if (!parts.classes.every(name => classes.includes(name))) return false;
  return parts.attrs.every(([name, value]) => {
    const actual = node.getAttribute(name);
    return actual !== null && (value === undefined || actual === value);
  });
}

function matchesSelector(node, selector) {
  return selector.split(',').some(alternative => {
    const chain = alternative.trim().split(/\s+/u).map(parseCompound);
    if (!matchesCompound(node, chain.at(-1))) return false;
    let index = chain.length - 2;
    for (let current = node.parentNode; current && index >= 0; current = current.parentNode) {
      if (current.tagName && matchesCompound(current, chain[index])) index -= 1;
    }
    return index < 0;
  });
}

function descendants(node, found = []) {
  for (const child of node.children) { found.push(child); descendants(child, found); }
  return found;
}

export class TableElement {
  constructor(tagName, doc) {
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.ownText = '';
    this.value = '';
    this.disabled = false;
    this.hidden = false;
    this.open = false;
    this.parentNode = null;
    this.style = { setProperty() {}, removeProperty() {} };
    this.dataset = {};
    this.classList = {
      add: (...names) => { for (const name of names) if (!this.classList.contains(name)) this.className = `${this.className} ${name}`.trim(); },
      remove: (...names) => { this.className = this.className.split(/\s+/u).filter(value => value && !names.includes(value)).join(' '); },
      contains: name => this.className.split(/\s+/u).includes(name),
      toggle: (name, force) => { const on = force ?? !this.classList.contains(name); if (on) this.classList.add(name); else this.classList.remove(name); return on; },
    };
  }

  get textContent() { return `${this.ownText}${this.children.map(child => child.textContent).join('')}`; }
  set textContent(value) { this.children = []; this.ownText = value == null ? '' : String(value); }
  get isConnected() { for (let node = this; node; node = node.parentNode) if (node === this.ownerDocument.body) return true; return false; }
  get firstChild() { return this.children[0] ?? null; }
  get parentElement() { return this.parentNode; }

  detach() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; }
  adopt(node) {
    if (node == null || node === false) return null;
    const child = typeof node === 'object' ? node : Object.assign(new TableElement('#text', this.ownerDocument), { ownText: String(node) });
    child.detach();
    child.parentNode = this;
    return child;
  }
  append(...nodes) { for (const node of nodes) { const child = this.adopt(node); if (child) this.children.push(child); } }
  appendChild(node) { this.append(node); return node; }
  prepend(...nodes) { const added = nodes.map(node => this.adopt(node)).filter(Boolean); this.children.unshift(...added); }
  insertBefore(node, reference) {
    const child = this.adopt(node);
    const index = this.children.indexOf(reference);
    if (index < 0) this.children.push(child); else this.children.splice(index, 0, child);
    return node;
  }
  before(...nodes) { const parent = this.parentNode; for (const node of nodes) parent?.insertBefore(node, this); }
  after(...nodes) { const parent = this.parentNode; const next = parent?.children[parent.children.indexOf(this) + 1]; for (const node of nodes) parent?.insertBefore(node, next); }
  replaceWith(...nodes) { this.before(...nodes); this.detach(); }
  replaceChildren(...nodes) { for (const child of this.children) child.parentNode = null; this.children = []; this.ownText = ''; this.append(...nodes); }
  remove() { this.detach(); }
  contains(node) { for (let current = node; current; current = current.parentNode) if (current === this) return true; return false; }

  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'class') this.className = String(value); }
  getAttribute(name) { return name === 'class' ? (this.className || null) : Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; }
  hasAttribute(name) { return this.getAttribute(name) !== null; }
  removeAttribute(name) { delete this.attributes[name]; }
  toggleAttribute(name, force) { const on = force ?? !this.hasAttribute(name); if (on) this.setAttribute(name, ''); else this.removeAttribute(name); return on; }

  addEventListener(name, callback) { const list = this.listeners.get(name) ?? []; list.push(callback); this.listeners.set(name, list); }
  removeEventListener(name, callback) { this.listeners.set(name, (this.listeners.get(name) ?? []).filter(value => value !== callback)); }
  dispatchEvent(event) {
    const shared = event;
    shared.target ??= this;
    let stopped = false;
    shared.stopPropagation = () => { stopped = true; };
    shared.preventDefault = () => { shared.defaultPrevented = true; };
    for (let node = this; node && !stopped; node = node.parentNode) {
      shared.currentTarget = node;
      for (const callback of node.listeners?.get(shared.type) ?? []) (typeof callback === 'function' ? callback : callback.handleEvent).call(callback, shared);
      if (shared.bubbles === false) break;
    }
    return !shared.defaultPrevented;
  }
  click() {
    if (this.disabled) return;
    const allowed = this.dispatchEvent({ type: 'click', bubbles: true });
    if (!allowed || this.tagName !== 'BUTTON' || this.getAttribute('type') === 'button') return;
    const formId = this.getAttribute('form');
    let form = formId ? descendants(this.ownerDocument.body).find(node => node.tagName === 'FORM' && node.getAttribute('id') === formId) : null;
    for (let node = this.parentNode; !form && node; node = node.parentNode) if (node.tagName === 'FORM') form = node;
    form?.requestSubmit();
  }
  requestSubmit() { this.dispatchEvent({ type: 'submit', bubbles: true }); }
  focus() { this.ownerDocument.activeElement = this; }
  blur() {}
  select() {}
  showModal() { this.open = true; }
  show() { this.open = true; }
  close() { if (!this.open) return; this.open = false; this.dispatchEvent({ type: 'close', bubbles: false }); }
  showPopover() {}
  hidePopover() {}
  scrollIntoView() {}
  setCustomValidity() {}
  reportValidity() { return true; }
  checkValidity() { return true; }
  animate() { return { finished: Promise.resolve(), cancel() {}, onfinish: null }; }
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  matches(selector) { return matchesSelector(this, selector); }
  closest(selector) { for (let node = this; node?.tagName; node = node.parentNode) if (node.matches(selector)) return node; return null; }
  querySelectorAll(selector) { return descendants(this).filter(node => node.tagName !== '#TEXT' && matchesSelector(node, selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

export function createTableDocument() {
  const listeners = new Map();
  const doc = {
    activeElement: null,
    createElement: tag => new TableElement(tag, doc),
    createElementNS: (_namespace, tag) => new TableElement(tag, doc),
    createTextNode: value => Object.assign(new TableElement('#text', doc), { ownText: String(value) }),
    createDocumentFragment: () => new TableElement('#fragment', doc),
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: name => listeners.delete(name),
    querySelector: selector => doc.body.querySelector(selector),
    querySelectorAll: selector => doc.body.querySelectorAll(selector),
    defaultView: {
      // Reduced motion makes drawer close immediately instead of waiting for an animation.
      matchMedia: query => ({ matches: String(query).includes('reduce'), addEventListener() {}, removeEventListener() {} }),
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      requestAnimationFrame: callback => setTimeout(callback, 0),
      cancelAnimationFrame: id => clearTimeout(id),
      addEventListener() {},
      removeEventListener() {},
    },
  };
  doc.documentElement = new TableElement('html', doc);
  doc.body = new TableElement('body', doc);
  doc.documentElement.append(doc.body);
  return doc;
}
