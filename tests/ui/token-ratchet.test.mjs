import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const { test } = process.env.VITEST ? await import('vitest') : await import('node:test');
const ui = fileURLToPath(new URL('../../ui/', import.meta.url));
const source = 'brainbase-tokens.css';
const read = file => readFileSync(join(ui, file), 'utf8');
const uncomment = css => css.replace(/\/\*[\s\S]*?\*\//g, ' ');
const tokens = new Set(Array.from(
  uncomment(read(source)).matchAll(/(--bb-(?:color|font)-[\w-]+)\s*:/g), match => match[1],
));

// Existing occurrences only. Lower the corresponding ceiling when migrating a file.
// A new stylesheet or category starts at zero.
const ceilings = {
  'foundation-overview.css': { color: 3 },
  'graph-projects-view.css': { weight: 1 },
  'inbox.css': { weight: 10 },
  'judgment-history.css': { color: 13, weight: 1 },
  'judgment-view.css': { color: 21, family: 2 },
  'meeting-minutes-lineage.css': { color: 27 },
  'meeting-minutes-page.css': { weight: 17 },
  'meeting-minutes-storage.css': { family: 2 },
  'objective-editor.css': { color: 22, family: 1, weight: 1 },
  'outcome-knowledge.css': { color: 33, family: 1, weight: 3 },
  'people-and-companies-view.css': { color: 19, weight: 3 },
  'project-workspace.css': { weight: 17 },
  'value-proof-review.css': { color: 20, family: 1, weight: 1 },
  'workspace-kit.css': { weight: 62 },
  'world/world-canvas-ui.css': { color: 40, family: 1 },
};

function inspect(css) {
  const found = { color: [], family: [], weight: [], unknown: [] };
  // Only inspect declaration values, so ID selectors and URL fragments are harmless.
  const clean = uncomment(css).replace(/url\([^)]*\)/gi, 'url()');
  for (const [, property, raw] of clean.matchAll(/(?:^|[;{])\s*([\w-]+)\s*:\s*([^;{}]+)/g)) {
    const value = raw.replace(/\s*!important\s*$/i, '').trim();
    const unquoted = value.replace(/"[^"]*"|'[^']*'/g, '""');
    for (const [literal] of unquoted.matchAll(/#(?:[a-f\d]{8}|[a-f\d]{6}|[a-f\d]{3,4})\b|\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color)\(\s*(?!\s*var\()[^)]*\)/gi)) {
      found.color.push(literal);
    }
    // Optional host overrides can supply a fallback. Check every required reference.
    for (const [, name] of unquoted.matchAll(/var\(\s*(--bb-(?:color|font)-[\w-]+)\s*\)/g)) {
      if (!tokens.has(name)) found.unknown.push(name);
    }
    if (/^(inherit|initial|unset|revert|revert-layer)$/i.test(value)) continue;
    // Shorthand may include weight, size and line height before the family.
    const family = property.toLowerCase() === 'font'
      ? value.replace(/^[^,]*\s+(?=var\(\s*--[\w-]+\s*\)$)/i, '')
      : value;
    if (/^font(-family)?$/i.test(property) && !/^var\(\s*--[\w-]+\s*\)$/i.test(family)) {
      found.family.push(value);
    }
    if (/^font-weight$/i.test(property) && /^(?:\d+|bold|normal|lighter|bolder)$/i.test(value)) {
      found.weight.push(value);
    }
  }
  return found;
}

function violations(file, css, limits = ceilings[file]) {
  const errors = [];
  for (const [kind, values] of Object.entries(inspect(css))) {
    const limit = limits?.[kind] ?? 0;
    if (values.length > limit) {
      errors.push(`${file} ${kind}: ${values.length} > ${limit} (${values.slice(limit).join(', ')})`);
    }
  }
  return errors;
}

test('UI styles stay within the shared token contract', () => {
  for (const name of ['--bb-color-ink', '--bb-color-paper', '--bb-font-sans', '--bb-font-mono']) {
    assert.ok(tokens.has(name), `Missing ${name} in ${source}`);
  }
  const files = readdirSync(ui, { recursive: true })
    .map(file => file.split(sep).join('/'))
    .filter(file => file.endsWith('.css') && file !== source);
  assert.ok(files.length > 0);
  assert.deepEqual(files.flatMap(file => violations(file, read(file))), []);
});

test('token values, inheritance and non-color hashes are allowed', () => {
  assert.deepEqual(violations('new.css', `
    /* color: #bad; font-family: Arial; */
    #abc { color: color-mix(in srgb, var(--bb-color-ink) 70%, transparent);
      background: url(#fff); content: "#123"; font: inherit;
      font-family: var(--bb-font-sans); font-weight: var(--bb-font-weight-body);
      border-color: rgba(var(--bb-scrollbar-rgb), 0.5);
    }
    .code { font: var(--size)/1.5 var(--bb-font-mono) }
  `), []);
});

test('counts individual colors, including fallbacks and gradient stops', () => {
  const css = `.bad { --local: #aBcD; color: var(--bb-color-ink, #123);
    background: linear-gradient(#abcdef, #11223344, rgb(1 2 3 / 50%), hsl(0 0% 0%)) }`;
  assert.deepEqual(inspect(css).color,
    ['#aBcD', '#123', '#abcdef', '#11223344', 'rgb(1 2 3 / 50%)', 'hsl(0 0% 0%)']);
});

test('flags literal font families, shorthand, weights and missing tokens independently', () => {
  assert.deepEqual(inspect(`.bad { font-family: "Noto Sans JP", sans-serif;
    font: italic 14px Arial; font-weight: 600 !important;
    font-family: var(--bb-font-sans, system-ui); color: var(--bb-color-typo) }`), {
    color: [],
    family: ['"Noto Sans JP", sans-serif', 'italic 14px Arial', 'var(--bb-font-sans, system-ui)'],
    weight: ['600'],
    unknown: ['--bb-color-typo'],
  });
});

test('one extra occurrence fails even in a file with existing literals', () => {
  const check = css => violations('example.css', css, { color: 1 });
  const css = '.example { color: #abc }';
  assert.deepEqual(check(css), []);
  assert.equal(check(css + '.extra { color: #abc }').length, 1);
  assert.equal(check('.extra { font-family: Arial }').length, 1);
  assert.equal(violations('nested/new.css', css).length, 1);
});
